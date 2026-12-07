"use client";

import { useRef, useState } from "react";
import {
  Button,
  Card,
  DataTable,
  ErrorSummary,
  StatusBadge,
  ConfirmationDialog,
} from "@keeper/ui";
import { adminBrowserRequest } from "@/lib/admin-browser-api";
import type {
  CandidateQueueResponse,
  CandidateReviewSummary,
  CandidateDetailResponse,
  CandidateDecisionRequest,
  InterviewStatusUpdate,
  InformationRequestCreate,
  InformationRequestResponse,
  PlanSummary,
} from "@/lib/review-onboarding-api";

type Requester = (path: string, init?: RequestInit) => Promise<Response>;

const STATUS_TONE: Record<
  string,
  "neutral" | "success" | "warning" | "danger"
> = {
  under_review: "warning",
  interview: "warning",
  conditionally_selected: "success",
  more_information_required: "warning",
  declined: "danger",
  withdrawn: "danger",
};
const INFORMATION_REQUEST_STATUSES = new Set(["under_review", "interview"]);
const INTERVIEW_STATUSES = new Set([
  "under_review",
  "more_information_required",
  "interview",
]);

function informationRequestHint(status: string): string {
  if (status === "application_submitted") {
    return (
      "Information can be requested only while this selected application is under review or in interview. " +
      "Begin review first when it is newly submitted."
    );
  }
  if (status === "more_information_required") {
    return "An information request is already pending for this application and is awaiting the candidate's response.";
  }
  return "Information can be requested only while this selected application is under review or in interview.";
}

class ReviewRequestError extends Error {
  constructor(public readonly status: number) {
    super(`review request failed (${status})`);
  }
}

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** Render the stored YYYY-MM value without depending on the browser locale. */
function displayMonth(value: string | null | undefined): string {
  if (!value) return "—";
  const [year, month] = value.split("-");
  const name = MONTH_NAMES[Number(month) - 1];
  return name && year ? `${name} ${year}` : value;
}

function displayText(value: string | null | undefined): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : "Not provided";
}

const CONTACT_METHOD_LABELS: Record<string, string> = {
  email: "Email",
  phone: "Phone",
  no_preference: "No preference",
};

const REFERRAL_LABELS: Record<string, string> = {
  keeper_website: "Keeper website",
  search: "Search engine",
  social_media: "Social media",
  employee_or_agent_referral: "Employee or agent referral",
  event: "Event",
  other: "Other",
  prefer_not_to_say: "Prefer not to say",
};

function SubmittedApplication({
  application,
}: {
  application: CandidateDetailResponse["application"];
}) {
  const location = [
    application.city,
    application.region,
    application.country_code,
  ]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(", ");
  return (
    <section
      className="application-summary"
      aria-labelledby="application-summary-heading"
    >
      <h3 id="application-summary-heading">Submitted application</h3>
      <dl className="application-details">
        <div>
          <dt>Email</dt>
          <dd>{displayText(application.email)}</dd>
        </div>
        <div>
          <dt>Phone</dt>
          <dd>{displayText(application.phone)}</dd>
        </div>
        <div>
          <dt>Location</dt>
          <dd>{location || "Not provided"}</dd>
        </div>
        <div>
          <dt>Preferred contact</dt>
          <dd>
            {application.preferred_contact_method
              ? (CONTACT_METHOD_LABELS[application.preferred_contact_method] ??
                application.preferred_contact_method.replace(/_/g, " "))
              : "Not provided"}
          </dd>
        </div>
        <div>
          <dt>Available from</dt>
          <dd>{displayText(application.available_from)}</dd>
        </div>
        <div>
          <dt>Referral source</dt>
          <dd>
            {application.referral_source
              ? (REFERRAL_LABELS[application.referral_source] ??
                application.referral_source.replace(/_/g, " "))
              : "Not provided"}
            {application.referral_detail
              ? ` — ${application.referral_detail}`
              : ""}
          </dd>
        </div>
        <div>
          <dt>Submitted</dt>
          <dd>{application.submitted_at ?? "Not submitted"}</dd>
        </div>
        <div>
          <dt>Application revision</dt>
          <dd>
            {application.revision} ({application.schema_version})
          </dd>
        </div>
      </dl>

      <div className="application-prose">
        <h4>Why they want to join Keeper</h4>
        {application.interest_statement ? (
          <p className="application-prose-body">
            {application.interest_statement}
          </p>
        ) : (
          <p className="muted">Not provided</p>
        )}
      </div>

      <div className="application-prose">
        <h4>Relevant experience</h4>
        {application.relevant_experience ? (
          <p className="application-prose-body">
            {application.relevant_experience}
          </p>
        ) : (
          <p className="muted">Not provided</p>
        )}
      </div>

      <h4>Employment history</h4>
      {application.employment.length === 0 ? (
        <p className="muted">No employment entries provided.</p>
      ) : (
        <DataTable
          caption="Employment history provided by the applicant"
          headers={["Employer", "Role", "Period", "Summary"]}
          rows={application.employment.map((entry) => [
            <span key="employer">{entry.employer_name}</span>,
            <span key="role">{entry.role_title}</span>,
            <span key="period">
              {displayMonth(entry.start_month)} –{" "}
              {entry.currently_employed
                ? "Present"
                : displayMonth(entry.end_month)}
            </span>,
            <span key="summary">{entry.summary ?? "—"}</span>,
          ])}
        />
      )}

      <h4>Education and training</h4>
      {application.education.length === 0 ? (
        <p className="muted">No education entries provided.</p>
      ) : (
        <DataTable
          caption="Education and training provided by the applicant"
          headers={["Institution", "Program", "Completed"]}
          rows={application.education.map((entry) => [
            <span key="institution">{entry.institution_name}</span>,
            <span key="program">{entry.program_name}</span>,
            <span key="year">{entry.completion_year ?? "Not provided"}</span>,
          ])}
        />
      )}

      <dl className="application-details application-consent">
        <div>
          <dt>Privacy disclosure acknowledged</dt>
          <dd>
            {application.privacy_acknowledged
              ? `Yes — ${application.privacy_disclosure_version ?? "version not recorded"}`
              : "No"}
            {application.privacy_acknowledged_at
              ? ` at ${application.privacy_acknowledged_at}`
              : ""}
          </dd>
        </div>
        <div>
          <dt>Information accuracy confirmed</dt>
          <dd>{application.information_accuracy_confirmed ? "Yes" : "No"}</dd>
        </div>
      </dl>
    </section>
  );
}

export function CandidateReviewPipeline({
  initialQueue,
  initialPlans,
  requester = adminBrowserRequest,
}: {
  initialQueue: CandidateQueueResponse;
  initialPlans: PlanSummary[];
  requester?: Requester;
}) {
  const [queue, setQueue] = useState(initialQueue);
  const [selected, setSelected] = useState<CandidateReviewSummary | null>(null);
  const [detail, setDetail] = useState<CandidateDetailResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [onboardingPlanId, setOnboardingPlanId] = useState("");

  const [decisionTarget, setDecisionTarget] =
    useState<CandidateReviewSummary | null>(null);
  const [decision, setDecision] = useState<"declined" | "withdrawn">(
    "declined",
  );
  const [reason, setReason] = useState("");
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  async function openDetail(candidate: CandidateReviewSummary) {
    setSelected(candidate);
    setDetail(null);
    setBusy(true);
    setErrors([]);
    try {
      const response = await requester(
        `/api/v1/admin/candidates/${candidate.candidate_id}?application_id=${candidate.application_id}`,
      );
      if (!response.ok) throw new Error("detail unavailable");
      setDetail((await response.json()) as CandidateDetailResponse);
    } catch {
      setErrors(["Could not load candidate detail."]);
    } finally {
      setBusy(false);
    }
  }

  async function postJson<T>(path: string, body: unknown): Promise<T> {
    const response = await requester(path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    });
    if (!response.ok) throw new ReviewRequestError(response.status);
    return (await response.json()) as T;
  }

  async function saveInterview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !selected ||
      !detail ||
      detail.application_id !== selected.application_id ||
      !INTERVIEW_STATUSES.has(detail.status)
    )
      return;
    if (busy) return;
    setBusy(true);
    setErrors([]);
    setNotice("Recording interview status…");
    const form = new FormData(event.currentTarget);
    const payload: InterviewStatusUpdate = {
      application_id: selected.application_id,
      interview_status: String(
        form.get("interview_status") ?? "scheduled",
      ) as InterviewStatusUpdate["interview_status"],
      notes: String(form.get("notes") ?? "") || null,
    };
    try {
      const updated = await postJson<CandidateDetailResponse>(
        `/api/v1/admin/candidates/${selected.candidate_id}/interview`,
        payload,
      );
      setDetail(updated);
      setNotice("Interview status recorded.");
    } catch {
      setErrors(["Interview status could not be recorded."]);
      setNotice("");
    } finally {
      setBusy(false);
    }
  }

  async function requestInfo(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !selected ||
      !detail ||
      detail.application_id !== selected.application_id
    )
      return;
    if (busy) return;
    if (!INFORMATION_REQUEST_STATUSES.has(detail.status)) {
      setErrors([
        "Begin review for this selected application before requesting information.",
      ]);
      return;
    }
    setBusy(true);
    setErrors([]);
    setNotice("Sending information request…");
    const form = new FormData(event.currentTarget);
    const payload: InformationRequestCreate = {
      application_id: selected.application_id,
      message: String(form.get("message") ?? "").trim(),
    };
    try {
      await postJson<InformationRequestResponse>(
        `/api/v1/admin/candidates/${selected.candidate_id}/information-requests`,
        payload,
      );
      setDetail((current) =>
        current?.application_id === selected.application_id
          ? { ...current, status: "more_information_required" }
          : current,
      );
      setQueue((current) => ({
        ...current,
        items: current.items.map((item) =>
          item.application_id === selected.application_id
            ? { ...item, status: "more_information_required" }
            : item,
        ),
      }));
      setNotice("Information request sent.");
    } catch (error) {
      setErrors([
        error instanceof ReviewRequestError && error.status === 409
          ? "Information can be requested only while the selected application is under review or in interview."
          : "The information request could not be sent for the selected application.",
      ]);
      setNotice("");
    } finally {
      setBusy(false);
    }
  }

  async function recordProgressDecision(
    target: "under_review" | "conditionally_selected",
  ) {
    if (!selected || busy) return;
    setBusy(true);
    setErrors([]);
    setNotice("Recording application decision…");
    const payload: CandidateDecisionRequest = {
      application_id: selected.application_id,
      decision: target,
      reason: null,
    };
    try {
      const updated = await postJson<CandidateDetailResponse>(
        `/api/v1/admin/candidates/${selected.candidate_id}/decision`,
        payload,
      );
      setDetail(updated);
      setQueue((previous) => ({
        ...previous,
        items: previous.items.map((item) =>
          item.application_id === selected.application_id
            ? { ...item, status: updated.status }
            : item,
        ),
      }));
      setNotice(
        target === "under_review"
          ? "Application moved into review."
          : "Application conditionally selected.",
      );
    } catch {
      setErrors([
        "The application transition was rejected for its current status.",
      ]);
      setNotice("");
    } finally {
      setBusy(false);
    }
  }

  async function confirmDecision() {
    if (!decisionTarget) return;
    setBusy(true);
    setErrors([]);
    setNotice("Recording decision…");
    const payload: CandidateDecisionRequest = {
      application_id: decisionTarget.application_id,
      decision,
      reason: reason.trim() || null,
    };
    try {
      const updated = await postJson<CandidateDetailResponse>(
        `/api/v1/admin/candidates/${decisionTarget.candidate_id}/decision`,
        payload,
      );
      setQueue((prev) => ({
        ...prev,
        items: prev.items.filter(
          (item) => item.application_id !== decisionTarget.application_id,
        ),
        total: Math.max(0, prev.total - 1),
      }));
      setDetail(updated);
      setSelected(null);
      setDecisionTarget(null);
      setReason("");
      setNotice(
        decision === "declined"
          ? "Candidate declined and recorded."
          : "Candidate withdrawal recorded.",
      );
    } catch {
      setErrors([
        "The decision was rejected. Decline/withdraw requires a reason and a valid current status.",
      ]);
      setNotice("");
    } finally {
      setBusy(false);
    }
  }

  async function assignOnboarding(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !selected ||
      !detail ||
      detail.application_id !== selected.application_id ||
      detail.status !== "conditionally_selected" ||
      !onboardingPlanId ||
      busy
    )
      return;
    setBusy(true);
    setErrors([]);
    setNotice("Assigning onboarding plan to this exact application…");
    try {
      const response = await requester(
        `/api/v1/admin/candidates/${selected.candidate_id}/assign-onboarding?plan_id=${encodeURIComponent(onboardingPlanId)}&application_id=${encodeURIComponent(selected.application_id)}`,
        { method: "POST" },
      );
      if (!response.ok) throw new ReviewRequestError(response.status);
      setDetail((current) =>
        current ? { ...current, status: "onboarding_in_progress" } : current,
      );
      setQueue((current) => ({
        ...current,
        items: current.items.map((item) =>
          item.application_id === selected.application_id
            ? { ...item, status: "onboarding_in_progress" }
            : item,
        ),
      }));
      setNotice("Onboarding assigned to the selected application attempt.");
    } catch {
      setErrors([
        "Onboarding assignment was rejected. Confirm this exact application is conditionally selected and the plan remains active.",
      ]);
      setNotice("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="review-pipeline">
      <p role="status" aria-live="polite">
        {notice}
      </p>
      <ErrorSummary errors={errors} />

      <section aria-labelledby="queue-heading">
        <h2 id="queue-heading">Review queue ({queue.total})</h2>
        {queue.items.length === 0 ? (
          <p>No candidates are currently awaiting review.</p>
        ) : (
          <DataTable
            caption="Candidates awaiting review"
            headers={["Name", "Opportunity", "Status", "Interview", "Actions"]}
            rows={queue.items.map((item) => [
              <span key="name">
                {item.given_name ?? "—"} {item.family_name ?? ""}
                <br />
                <span className="visually-hidden">email </span>
                <span className="muted">{item.email}</span>
              </span>,
              <span key="opportunity">
                {item.source_posting_title}
                <br />
                <span className="muted">Attempt {item.attempt_number}</span>
              </span>,
              <StatusBadge
                key="status"
                tone={STATUS_TONE[item.status] ?? "neutral"}
              >
                {item.status.replace(/_/g, " ")}
              </StatusBadge>,
              <span key="interview">
                {item.interview_status
                  ? item.interview_status.replace(/_/g, " ")
                  : "—"}
              </span>,
              <Button
                key="actions"
                type="button"
                onClick={() => openDetail(item)}
                disabled={busy}
                aria-label={`Review ${item.given_name ?? "candidate"} for ${item.source_posting_title}, attempt ${item.attempt_number}`}
              >
                Review
              </Button>,
            ])}
          />
        )}
      </section>

      {selected && detail ? (
        <Card aria-labelledby="detail-heading">
          <h2 id="detail-heading">
            {detail.given_name ?? "Candidate"} {detail.family_name ?? ""}
          </h2>
          <p>
            Opportunity: <strong>{detail.source_posting_title}</strong> ·
            Attempt {detail.attempt_number}
          </p>
          <p>
            Status:{" "}
            <StatusBadge>{detail.status.replace(/_/g, " ")}</StatusBadge>
          </p>
          <SubmittedApplication application={detail.application} />
          {detail.interview_status ? (
            <p>
              Interview: {detail.interview_status.replace(/_/g, " ")}
              {detail.interview_notes ? ` — ${detail.interview_notes}` : ""}
            </p>
          ) : null}

          <form className="card" onSubmit={saveInterview} aria-busy={busy}>
            <h3>Record interview status</h3>
            <fieldset disabled={busy || !INTERVIEW_STATUSES.has(detail.status)}>
              <legend className="visually-hidden">
                Selected application interview
              </legend>
              <label htmlFor="interview-status">Interview status</label>
              <select
                id="interview-status"
                name="interview_status"
                defaultValue="scheduled"
              >
                <option value="scheduled">Scheduled</option>
                <option value="completed">Completed</option>
                <option value="cancelled">Cancelled</option>
                <option value="no_show">No show</option>
              </select>
              <label htmlFor="interview-notes">Notes (plain text)</label>
              <textarea id="interview-notes" name="notes" maxLength={1000} />
              <div className="button-row">
                <Button
                  type="submit"
                  disabled={busy || !INTERVIEW_STATUSES.has(detail.status)}
                >
                  Save interview status
                </Button>
              </div>
            </fieldset>
            {!INTERVIEW_STATUSES.has(detail.status) ? (
              <p className="notice">
                Begin review for this selected application before recording an
                interview.
              </p>
            ) : null}
          </form>

          <form className="card" onSubmit={requestInfo} aria-busy={busy}>
            <h3>Request information</h3>
            <p>
              Selected opportunity:{" "}
              <strong>{detail.source_posting_title}</strong>, attempt{" "}
              {detail.attempt_number}.
            </p>
            <fieldset
              disabled={
                busy || !INFORMATION_REQUEST_STATUSES.has(detail.status)
              }
            >
              <legend className="visually-hidden">
                Selected application information request
              </legend>
              <label htmlFor="info-message">Message to candidate</label>
              <textarea
                id="info-message"
                name="message"
                maxLength={2000}
                required
              />
              <div className="button-row">
                <Button
                  type="submit"
                  disabled={
                    busy || !INFORMATION_REQUEST_STATUSES.has(detail.status)
                  }
                >
                  Send request
                </Button>
              </div>
            </fieldset>
            {!INFORMATION_REQUEST_STATUSES.has(detail.status) ? (
              <p className="notice">{informationRequestHint(detail.status)}</p>
            ) : null}
          </form>

          <div className="button-row">
            {detail.status === "application_submitted" ||
            detail.status === "more_information_required" ? (
              <Button
                type="button"
                disabled={busy}
                onClick={() => recordProgressDecision("under_review")}
              >
                Begin review
              </Button>
            ) : null}
            {detail.status === "under_review" ||
            detail.status === "interview" ? (
              <Button
                type="button"
                disabled={busy}
                onClick={() => recordProgressDecision("conditionally_selected")}
              >
                Conditionally select application
              </Button>
            ) : null}
            <Button
              type="button"
              className="button-danger"
              disabled={busy}
              onClick={() => {
                setDecision("declined");
                setReason("");
                setDecisionTarget(selected);
              }}
            >
              Decline candidate
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() => {
                setDecision("withdrawn");
                setReason("");
                setDecisionTarget(selected);
              }}
            >
              Mark withdrawn
            </Button>
          </div>
          {detail.status === "conditionally_selected" ? (
            <form className="card" onSubmit={assignOnboarding} aria-busy={busy}>
              <h3>Assign onboarding to this application</h3>
              <p>
                Candidate:{" "}
                <strong>
                  {detail.given_name ?? "Candidate"} {detail.family_name ?? ""}
                </strong>
                <br />
                Opportunity: <strong>{detail.source_posting_title}</strong>
                <br />
                Application attempt: <strong>{detail.attempt_number}</strong>
              </p>
              <label htmlFor="onboarding-plan">Active onboarding plan</label>
              <select
                id="onboarding-plan"
                value={onboardingPlanId}
                onChange={(event) => setOnboardingPlanId(event.target.value)}
                required
              >
                <option value="">Select a plan</option>
                {initialPlans
                  .filter((plan) => plan.is_active)
                  .map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.name}
                    </option>
                  ))}
              </select>
              <p>
                Confirming creates a new assignment generation for this exact
                application. It does not activate the candidate or grant an
                agent role.
              </p>
              <Button type="submit" disabled={busy || !onboardingPlanId}>
                Confirm onboarding assignment
              </Button>
            </form>
          ) : null}
        </Card>
      ) : selected ? (
        <p role="status">Loading candidate detail…</p>
      ) : (
        <Card>
          <h2>Application actions</h2>
          <p>
            Select an application from the review queue above to open its
            actions. Every action is recorded against that exact opportunity and
            application attempt.
          </p>
          <ul>
            <li>
              <strong>Begin review</strong> — move a newly submitted application
              into review.
            </li>
            <li>
              <strong>Record interview status</strong> — scheduled, completed,
              cancelled, or no show, with plain-text notes.
            </li>
            <li>
              <strong>Request information</strong> — send one bounded message to
              the candidate; the application moves to “more information
              required” and the request appears in the candidate portal.
            </li>
            <li>
              <strong>Decide</strong> — conditionally select, decline, or mark
              the application withdrawn, with a reason and audit evidence.
            </li>
          </ul>
        </Card>
      )}

      <ConfirmationDialog
        title={
          decision === "declined"
            ? "Decline this candidate?"
            : "Mark candidate as withdrawn?"
        }
        open={decisionTarget !== null}
        onCancel={() => setDecisionTarget(null)}
        onConfirm={confirmDecision}
        dialogRef={dialogRef}
        busy={busy}
      >
        <p>
          A reason is recorded with the actor and timestamp. This is a
          controlled, audited status change.
        </p>
        <label htmlFor="decision-reason">
          Reason <span aria-hidden="true">*</span>
        </label>
        <textarea
          id="decision-reason"
          value={reason}
          maxLength={1000}
          onChange={(event) => setReason(event.target.value)}
          required
        />
      </ConfirmationDialog>
    </div>
  );
}
