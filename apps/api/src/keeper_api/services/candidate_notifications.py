"""Candidate submission notification.

A submitted candidate application is only visible in the administration review
queue, and nothing on the public site tells an administrator that one arrived.
This sends one bounded internal email when an application first moves from draft
to submitted.

Content boundary (owner decision 2026-12-07): the applicant's name and the
opportunity title, plus a link to the review queue. No contact details, no
statements, no employment or education entries, and no documents — those stay
behind the authenticated, audit-recorded review console.
"""

from __future__ import annotations

import logging
from email.message import EmailMessage

from keeper_api.core.config import Settings
from keeper_api.models.domain import CandidateApplication
from keeper_api.services.mail import send_message

logger = logging.getLogger(__name__)

ADMIN_CANDIDATES_PATH = "https://keeperfinancial.ca/admin/candidates"
MAILPIT_TAG = "keeper-local-candidate-notification"


def candidate_notification_recipient(settings: Settings) -> str | None:
    """The administrator address, falling back to the shared lead-notification one."""

    return settings.candidate_notification_admin_email or settings.lead_notification_admin_email


def _applicant_name(application: CandidateApplication) -> str:
    name = " ".join(
        part.strip()
        for part in (application.given_name, application.family_name)
        if part and part.strip()
    )
    return name or "A candidate"


def _recipient_message(
    *, settings: Settings, recipient_email: str, application: CandidateApplication
) -> EmailMessage:
    message = EmailMessage()
    message["From"] = settings.smtp_from
    message["To"] = recipient_email
    message["Subject"] = settings.candidate_notification_subject
    applicant = _applicant_name(application)
    opportunity = application.source_posting_title
    text = (
        "A new Keeper candidate application has been submitted for review.\n\n"
        f"Applicant: {applicant}\n"
        f"Opportunity: {opportunity}\n"
        f"Application attempt: {application.attempt_number}\n"
        f"Application reference: {application.id}\n\n"
        f"Open the protected review queue:\n{ADMIN_CANDIDATES_PATH}\n\n"
        "No contact details, application answers, or uploaded documents are included in "
        "this notification. Review them in the authenticated administration portal.\n"
    )
    html = (
        "<p>A new Keeper candidate application has been submitted for review.</p>"
        f"<p><strong>Applicant:</strong> {applicant}<br />"
        f"<strong>Opportunity:</strong> {opportunity}<br />"
        f"<strong>Application attempt:</strong> {application.attempt_number}<br />"
        f"<strong>Application reference:</strong> <code>{application.id}</code></p>"
        f'<p>Open the protected <a href="{ADMIN_CANDIDATES_PATH}">review queue</a>.</p>'
        "<p>No contact details, application answers, or uploaded documents are included in "
        "this notification. Review them in the authenticated administration portal.</p>"
    )
    message.set_content(text)
    message.add_alternative(html, subtype="html")
    return message


def send_candidate_submission_notification(
    *, settings: Settings, application: CandidateApplication
) -> int:
    """Send the submission notification to the configured administrator.

    Returns the number of messages sent. Every failure is logged and swallowed so
    a mail problem can never fail, retry, or roll back an accepted submission.
    """

    if not settings.candidate_notification_email_enabled:
        logger.info(
            "Candidate notification email disabled; skipping application %s", application.id
        )
        return 0
    if not settings.smtp_enabled:
        logger.info("SMTP disabled; skipping candidate notification email for %s", application.id)
        return 0
    recipient_email = candidate_notification_recipient(settings)
    if not recipient_email:
        logger.info(
            "No candidate notification recipient configured; skipping application %s",
            application.id,
        )
        return 0
    try:
        message = _recipient_message(
            settings=settings,
            recipient_email=recipient_email,
            application=application,
        )
        send_message(
            settings=settings,
            recipient_email=recipient_email,
            message=message,
            tag=MAILPIT_TAG,
        )
    except Exception:
        logger.exception(
            "Failed to send candidate submission notification for %s; submission stands",
            application.id,
        )
        return 0
    return 1
