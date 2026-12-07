from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from keeper_api.db.session import get_db
from keeper_api.models.domain import (
    Candidate,
    CandidateApplication,
    CandidateOnboardingAssignment,
)
from keeper_api.models.statuses import CandidateStatus, InterviewStatus, OnboardingAssignmentStatus
from keeper_api.schemas.review_onboarding import (
    CandidateDecisionRequest,
    CandidateDetailResponse,
    CandidateQueueResponse,
    CandidateReviewSummary,
    InformationRequestCreate,
    InformationRequestResponse,
    InterviewStatusUpdate,
)
from keeper_api.services.auth import Principal, require_admin
from keeper_api.services.candidate_applications import candidate_application_response
from keeper_api.services.onboarding import (
    OnboardingError,
    assign_onboarding_plan,
    get_onboarding_plan,
)
from keeper_api.services.review import (
    CandidateProfileView,
    ReviewError,
    candidate_profile,
    candidate_review_queue,
    decide_candidate,
    get_review_application,
    record_interview_status,
    record_withdrawal,
    request_information,
)

router = APIRouter(prefix="/admin/candidates", tags=["admin review"])
NO_STORE = {"Cache-Control": "no-store"}


def _active_assignment(
    db: Session, application_id: uuid.UUID
) -> CandidateOnboardingAssignment | None:
    return db.scalar(
        select(CandidateOnboardingAssignment).where(
            CandidateOnboardingAssignment.application_id == application_id,
            CandidateOnboardingAssignment.status == OnboardingAssignmentStatus.ACTIVE.value,
        )
    )


def _summary(
    db: Session,
    candidate: Candidate,
    application: CandidateApplication,
    profile: CandidateProfileView,
) -> CandidateReviewSummary:
    assignment = _active_assignment(db, application.id)
    return CandidateReviewSummary(
        candidate_id=candidate.id,
        application_id=application.id,
        attempt_number=application.attempt_number,
        source_posting_slug=application.source_posting_slug,
        source_posting_title=application.source_posting_title,
        status=CandidateStatus(application.status),
        given_name=profile.given_name,
        family_name=profile.family_name,
        email=profile.email,
        interview_status=InterviewStatus(application.interview_status)
        if application.interview_status
        else None,
        assigned_onboarding_plan_id=assignment.onboarding_plan_id if assignment else None,
        created_at=application.created_at,
        updated_at=application.updated_at,
    )


def _detail(
    db: Session,
    candidate: Candidate,
    application: CandidateApplication,
    profile: CandidateProfileView,
) -> CandidateDetailResponse:
    assignment = _active_assignment(db, application.id)
    return CandidateDetailResponse(
        candidate_id=candidate.id,
        application_id=application.id,
        attempt_number=application.attempt_number,
        source_posting_slug=application.source_posting_slug,
        source_posting_title=application.source_posting_title,
        status=CandidateStatus(application.status),
        given_name=profile.given_name,
        family_name=profile.family_name,
        email=profile.email,
        application=candidate_application_response(db, application),
        interview_status=InterviewStatus(application.interview_status)
        if application.interview_status
        else None,
        interview_notes=application.interview_notes,
        interview_recorded_at=application.interview_recorded_at,
        assigned_onboarding_plan_id=assignment.onboarding_plan_id if assignment else None,
        assigned_onboarding_at=assignment.created_at if assignment else None,
        created_at=application.created_at,
        updated_at=application.updated_at,
    )


@router.get(
    "",
    response_model=CandidateQueueResponse,
    responses={
        401: {"description": "Authentication required"},
        403: {"description": "Admin denied"},
    },
)
def list_review_queue(
    response: Response,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0)] = 0,
    status_filter: Annotated[CandidateStatus | None, Query(alias="status")] = None,
    _: Principal = Depends(require_admin),
    db: Session = Depends(get_db),
) -> CandidateQueueResponse:
    response.headers.update(NO_STORE)
    rows, total = candidate_review_queue(db, limit=limit, offset=offset, status=status_filter)
    return CandidateQueueResponse(
        items=[
            _summary(db, candidate, application, candidate_profile(db, candidate, application))
            for application, candidate in rows
        ],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/{candidate_id}",
    response_model=CandidateDetailResponse,
    responses={
        401: {"description": "Authentication required"},
        403: {"description": "Admin denied or candidate access unavailable"},
        404: {"description": "Candidate not found"},
    },
)
def get_candidate_detail(
    candidate_id: uuid.UUID,
    application_id: uuid.UUID,
    response: Response,
    _: Principal = Depends(require_admin),
    db: Session = Depends(get_db),
) -> CandidateDetailResponse:
    response.headers.update(NO_STORE)
    try:
        candidate, application = get_review_application(db, candidate_id, application_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="candidate not found") from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    return _detail(db, candidate, application, candidate_profile(db, candidate, application))


@router.post(
    "/{candidate_id}/interview",
    response_model=CandidateDetailResponse,
    responses={
        401: {"description": "Authentication required"},
        403: {"description": "Admin denied or candidate access unavailable"},
        404: {"description": "Candidate not found"},
        409: {"description": "Lifecycle conflict"},
    },
)
def set_interview_status(
    candidate_id: uuid.UUID,
    payload: InterviewStatusUpdate,
    request: Request,
    response: Response,
    principal: Principal = Depends(require_admin),
    db: Session = Depends(get_db),
) -> CandidateDetailResponse:
    response.headers.update(NO_STORE)
    try:
        candidate, application = get_review_application(
            db, candidate_id, payload.application_id, lock=True
        )
        application = record_interview_status(
            db,
            candidate=candidate,
            application=application,
            interview_status=payload.interview_status,
            notes=payload.notes,
            actor_user_id=principal.user_id,
            request_id=request.state.request_id,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="candidate not found") from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ReviewError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return _detail(db, candidate, application, candidate_profile(db, candidate, application))


@router.post(
    "/{candidate_id}/information-requests",
    response_model=InformationRequestResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        401: {"description": "Authentication required"},
        403: {"description": "Admin denied or candidate access unavailable"},
        404: {"description": "Candidate not found"},
        409: {"description": "Lifecycle conflict"},
        422: {"description": "Validation failed"},
    },
)
def create_information_request(
    candidate_id: uuid.UUID,
    payload: InformationRequestCreate,
    request: Request,
    response: Response,
    principal: Principal = Depends(require_admin),
    db: Session = Depends(get_db),
) -> InformationRequestResponse:
    response.headers.update(NO_STORE)
    try:
        candidate, application = get_review_application(
            db, candidate_id, payload.application_id, lock=True
        )
        request_record = request_information(
            db,
            candidate=candidate,
            application=application,
            message=payload.message,
            actor_user_id=principal.user_id,
            request_id=request.state.request_id,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="candidate not found") from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ReviewError as exc:
        raise HTTPException(
            status_code=409,
            detail="information request is not available for the selected application status",
        ) from exc
    return InformationRequestResponse.model_validate(request_record, from_attributes=True)


@router.post(
    "/{candidate_id}/decision",
    response_model=CandidateDetailResponse,
    responses={
        401: {"description": "Authentication required"},
        403: {"description": "Admin denied or candidate access unavailable"},
        404: {"description": "Candidate not found"},
        409: {"description": "Invalid transition or required reason missing"},
    },
)
def decide_candidate_status(
    candidate_id: uuid.UUID,
    payload: CandidateDecisionRequest,
    request: Request,
    response: Response,
    principal: Principal = Depends(require_admin),
    db: Session = Depends(get_db),
) -> CandidateDetailResponse:
    response.headers.update(NO_STORE)
    try:
        candidate, application = get_review_application(
            db, candidate_id, payload.application_id, lock=True
        )
        if payload.decision == CandidateStatus.WITHDRAWN:
            application = record_withdrawal(
                db,
                candidate=candidate,
                application=application,
                reason=payload.reason,
                actor_user_id=principal.user_id,
                request_id=request.state.request_id,
            )
        else:
            application = decide_candidate(
                db,
                candidate=candidate,
                application=application,
                decision=payload.decision,
                reason=payload.reason,
                actor_user_id=principal.user_id,
                request_id=request.state.request_id,
            )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="candidate not found") from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ReviewError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return _detail(db, candidate, application, candidate_profile(db, candidate, application))


@router.post(
    "/{candidate_id}/assign-onboarding",
    response_model=dict,
    status_code=status.HTTP_201_CREATED,
    responses={
        401: {"description": "Authentication required"},
        403: {"description": "Admin denied or candidate access unavailable"},
        404: {"description": "Candidate or plan not found"},
        409: {"description": "Assignment conflict"},
    },
)
def assign_onboarding(
    candidate_id: uuid.UUID,
    plan_id: uuid.UUID,
    application_id: uuid.UUID,
    request: Request,
    response: Response,
    principal: Principal = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    response.headers.update(NO_STORE)
    try:
        candidate, application = get_review_application(db, candidate_id, application_id, lock=True)
        plan = get_onboarding_plan(db, plan_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail="candidate or plan not found") from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    try:
        assignment = assign_onboarding_plan(
            db,
            candidate=candidate,
            application=application,
            plan=plan,
            actor_user_id=principal.user_id,
            request_id=request.state.request_id,
        )
    except OnboardingError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {
        "assignment_id": str(assignment.id),
        "candidate_id": str(candidate.id),
        "application_id": str(application.id),
        "onboarding_plan_id": str(plan.id),
        "status": assignment.status,
    }
