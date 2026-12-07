"""Shared notification-mail transport.

Keeper sends a small number of internal notification emails (contact leads,
candidate submissions, borrower assignment). They all need the same behaviour:
use the local Mailpit HTTP endpoint when the stack is local, fall back to
loopback SMTP, otherwise talk to the configured SMTP relay. Extracting it here
keeps one implementation of the TLS/credential/fallback rules instead of a copy
per notification type.

Sending is deliberately *not* transactional: callers treat a failure as a
logged, non-fatal event so the business operation that triggered the mail still
succeeds.
"""

from __future__ import annotations

import json
import logging
import smtplib
from email.message import EmailMessage
from urllib import error, request

from keeper_api.core.config import Settings

logger = logging.getLogger(__name__)


def smtp_host_candidates(settings: Settings) -> list[str]:
    """The configured host, plus the loopback fallback a host process needs.

    A local API running outside Docker cannot resolve ``host.docker.internal``;
    trying both keeps local development working without special configuration.
    """

    candidates = [settings.smtp_host]
    if settings.app_env == "local" and settings.smtp_host == "host.docker.internal":
        candidates.append("127.0.0.1")
    return candidates


def mailpit_http_urls(settings: Settings) -> list[str]:
    if settings.app_env != "local" or settings.smtp_port != 54324:
        return []
    return [
        f"http://{host}:{settings.smtp_port}/api/v1/send" for host in smtp_host_candidates(settings)
    ]


def message_body(message: EmailMessage, content_type: str) -> str:
    if message.is_multipart():
        return "\n".join(
            part.get_content()
            for part in message.iter_parts()
            if part.get_content_type() == content_type
        )
    return message.get_content() if message.get_content_type() == content_type else ""


def send_via_mailpit_http_api(
    *,
    settings: Settings,
    recipient_email: str,
    message: EmailMessage,
    tag: str,
) -> bool:
    """Deliver through the local Mailpit HTTP API; no-op outside local Mailpit."""

    payload = {
        "From": {"Email": settings.smtp_from},
        "To": [{"Email": recipient_email}],
        "Subject": str(message["Subject"]),
        "Text": message_body(message, "text/plain"),
        "HTML": message_body(message, "text/html"),
        "Tags": [tag],
    }
    body = json.dumps(payload).encode("utf-8")
    urls = mailpit_http_urls(settings)
    for url in urls:
        try:
            api_request = request.Request(  # noqa: S310 - local-only http:// Mailpit URLs are constructed above.
                url,
                data=body,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with request.urlopen(api_request, timeout=10) as response:  # noqa: S310
                if 200 <= response.status < 300:
                    return True
        except (OSError, error.HTTPError, error.URLError):
            if url == urls[-1]:
                raise
            logger.info("Local Mailpit HTTP endpoint %s unavailable; trying fallback", url)
    return False


def send_message(
    *, settings: Settings, recipient_email: str, message: EmailMessage, tag: str
) -> None:
    """Send one message, preferring local Mailpit then SMTP. Raises on failure."""

    if send_via_mailpit_http_api(
        settings=settings, recipient_email=recipient_email, message=message, tag=tag
    ):
        return
    smtp_hosts = smtp_host_candidates(settings)
    for smtp_host in smtp_hosts:
        try:
            with smtplib.SMTP(smtp_host, settings.smtp_port, timeout=10) as server:
                if settings.smtp_use_tls:
                    server.starttls()
                password = (
                    settings.smtp_password.get_secret_value()
                    if settings.smtp_password is not None
                    else None
                )
                if settings.smtp_username and password:
                    server.login(settings.smtp_username, password)
                server.send_message(message)
            return
        except (OSError, smtplib.SMTPException):
            if smtp_host == smtp_hosts[-1]:
                raise
            logger.info(
                "Notification SMTP host %s unavailable; trying local fallback",
                smtp_host,
            )
