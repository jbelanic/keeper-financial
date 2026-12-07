"""Candidate submission notification: one bounded, PII-minimal admin email."""

from __future__ import annotations

import smtplib
from email.message import EmailMessage
from typing import ClassVar

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from keeper_api.core.config import Settings
from test_candidate_applications import (
    candidate_headers,
    complete_draft,
    start_application,
)


class FakeSMTP:
    messages: ClassVar[list[EmailMessage]] = []

    def __init__(self, host: str, port: int, timeout: int = 10) -> None:
        self.host = host
        self.port = port
        self.timeout = timeout

    def __enter__(self) -> FakeSMTP:
        return self

    def __exit__(self, exc_type: object, exc: object, traceback: object) -> None:
        return None

    def starttls(self) -> None:
        return None

    def login(self, user: str, password: str) -> None:
        return None

    def send_message(self, message: EmailMessage) -> None:
        self.messages.append(message)


class BrokenSMTP(FakeSMTP):
    def __init__(self, host: str, port: int, timeout: int = 10) -> None:
        raise smtplib.SMTPConnectError(421, "synthetic relay outage")


def message_text(message: EmailMessage) -> str:
    if message.is_multipart():
        return "\n".join(
            part.get_content()
            for part in message.iter_parts()
            if part.get_content_type() == "text/plain"
        )
    return message.get_content()


def enable_candidate_notifications(settings: Settings) -> None:
    settings.smtp_enabled = True
    settings.candidate_notification_email_enabled = True
    settings.candidate_notification_admin_email = "reviewer@example.test"
    settings.lead_notification_admin_email = None


def submit_complete_application(client: TestClient, db: Session) -> dict[str, object]:
    application = start_application(client, db)
    application_id = application["id"]
    saved = client.patch(
        f"/api/v1/candidate/applications/{application_id}",
        json=complete_draft(),
        headers=candidate_headers(),
    )
    assert saved.status_code == 200
    submitted = client.post(
        f"/api/v1/candidate/applications/{application_id}/submit",
        json={"expected_revision": saved.json()["revision"]},
        headers=candidate_headers(),
    )
    assert submitted.status_code == 200
    return submitted.json()


def test_submission_notifies_the_configured_admin_without_pii(
    client: TestClient, db: Session, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    enable_candidate_notifications(settings)
    settings.smtp_port = 1025
    FakeSMTP.messages = []
    monkeypatch.setattr("keeper_api.services.mail.smtplib.SMTP", FakeSMTP)

    submitted = submit_complete_application(client, db)

    assert [message["To"] for message in FakeSMTP.messages] == ["reviewer@example.test"]
    body = "\n".join(message_text(message) for message in FakeSMTP.messages)
    # What the administrator needs in order to act.
    assert "Synthetic Candidate" in body
    assert "Synthetic candidate opportunity" in body
    assert str(submitted["id"]) in body
    assert "/admin/candidates" in body
    # What must stay inside the authenticated portal.
    assert "+1 (416) 555-0100" not in body
    assert "new-candidate@example.test" not in body
    assert "General synthetic recruitment experience only." not in body
    assert "Synthetic Organization" not in body
    assert "Synthetic Institute" not in body
    assert "Synthetic automated test" not in body


def test_submission_notification_is_skipped_when_disabled(
    client: TestClient, db: Session, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings.smtp_enabled = True
    settings.candidate_notification_email_enabled = False
    settings.candidate_notification_admin_email = "reviewer@example.test"
    FakeSMTP.messages = []
    monkeypatch.setattr("keeper_api.services.mail.smtplib.SMTP", FakeSMTP)

    submitted = submit_complete_application(client, db)

    assert submitted["state"] == "submitted"
    assert FakeSMTP.messages == []


def test_submission_notification_is_skipped_when_smtp_is_disabled(
    client: TestClient, db: Session, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings.smtp_enabled = False
    settings.candidate_notification_email_enabled = True
    settings.candidate_notification_admin_email = "reviewer@example.test"
    FakeSMTP.messages = []
    monkeypatch.setattr("keeper_api.services.mail.smtplib.SMTP", FakeSMTP)

    submitted = submit_complete_application(client, db)

    assert submitted["state"] == "submitted"
    assert FakeSMTP.messages == []


def test_delivery_failure_does_not_fail_the_submission(
    client: TestClient, db: Session, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    enable_candidate_notifications(settings)
    settings.smtp_port = 1025
    monkeypatch.setattr("keeper_api.services.mail.smtplib.SMTP", BrokenSMTP)

    submitted = submit_complete_application(client, db)

    assert submitted["state"] == "submitted"
    assert submitted["status"] == "application_submitted"


def test_retrying_submit_does_not_send_a_second_notification(
    client: TestClient, db: Session, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    enable_candidate_notifications(settings)
    settings.smtp_port = 1025
    FakeSMTP.messages = []
    monkeypatch.setattr("keeper_api.services.mail.smtplib.SMTP", FakeSMTP)

    submitted = submit_complete_application(client, db)
    repeat = client.post(
        f"/api/v1/candidate/applications/{submitted['id']}/submit",
        json={"expected_revision": submitted["revision"]},
        headers=candidate_headers(),
    )

    assert repeat.status_code == 200
    assert repeat.json()["state"] == "submitted"
    assert len(FakeSMTP.messages) == 1


def test_recipient_falls_back_to_the_lead_administrator_address(
    client: TestClient, db: Session, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings.smtp_enabled = True
    settings.candidate_notification_email_enabled = True
    settings.candidate_notification_admin_email = None
    settings.lead_notification_admin_email = "shared-admin@example.test"
    settings.smtp_port = 1025
    FakeSMTP.messages = []
    monkeypatch.setattr("keeper_api.services.mail.smtplib.SMTP", FakeSMTP)

    submit_complete_application(client, db)

    assert [message["To"] for message in FakeSMTP.messages] == ["shared-admin@example.test"]


def test_no_recipient_configured_still_accepts_the_submission(
    client: TestClient, db: Session, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings.smtp_enabled = True
    settings.candidate_notification_email_enabled = True
    settings.candidate_notification_admin_email = None
    settings.lead_notification_admin_email = None
    FakeSMTP.messages = []
    monkeypatch.setattr("keeper_api.services.mail.smtplib.SMTP", FakeSMTP)

    submitted = submit_complete_application(client, db)

    assert submitted["state"] == "submitted"
    assert FakeSMTP.messages == []
