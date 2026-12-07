import { fireEvent, render, screen } from "@testing-library/react";
import type {
  CandidateDetailResponse,
  CandidateQueueResponse,
} from "@/lib/review-onboarding-api";

const applicationId = "00000000-0000-4000-8000-000000000111";
const candidateId = "00000000-0000-4000-8000-000000000333";
const postingId = "00000000-0000-4000-8000-000000000999";

const queue = {
  items: [
    {
      candidate_id: candidateId,
      application_id: applicationId,
      attempt_number: 1,
      source_posting_slug: "mortgage-agent",
      source_posting_title: "Mortgage agent",
      status: "application_submitted",
      given_name: "Synthetic",
      family_name: "Candidate",
      email: "synthetic@example.test",
      interview_status: null,
      assigned_onboarding_plan_id: null,
      created_at: "2026-07-18T12:00:00Z",
      updated_at: "2026-07-18T12:00:00Z",
    },
  ],
  total: 1,
  limit: 25,
  offset: 0,
} satisfies CandidateQueueResponse;

const submittedDetail: CandidateDetailResponse = {
  candidate_id: candidateId,
  application_id: applicationId,
  attempt_number: 1,
  source_posting_slug: "mortgage-agent",
  source_posting_title: "Mortgage agent",
  status: "application_submitted",
  given_name: "Synthetic",
  family_name: "Candidate",
  email: "synthetic@example.test",
  application: {
    id: applicationId,
    recruitment_posting_id: postingId,
    source_posting_slug: "mortgage-agent",
    source_posting_title: "Mortgage agent",
    source_posting_version: 3,
    schema_version: "candidate-application-2026-07-15-v1",
    revision: 4,
    state: "submitted",
    status: "application_submitted",
    email: "synthetic@example.test",
    given_name: "Synthetic",
    family_name: "Candidate",
    preferred_name: "Syn",
    phone: "+14165550100",
    city: "Toronto",
    region: "Ontario",
    country_code: "CA",
    preferred_contact_method: "phone",
    available_from: "2027-01-04",
    referral_source: "employee_or_agent_referral",
    referral_detail: "Referred by an existing agent.",
    interest_statement: "Synthetic interest statement shown to the reviewer.",
    relevant_experience: "Synthetic relevant experience shown to the reviewer.",
    employment: [
      {
        employer_name: "Synthetic Employer",
        role_title: "Synthetic Role",
        start_month: "2021-03",
        currently_employed: true,
        end_month: null,
        summary: "Synthetic employment summary.",
      },
      {
        employer_name: "Earlier Employer",
        role_title: "Earlier Role",
        start_month: "2018-01",
        currently_employed: false,
        end_month: "2021-02",
        summary: null,
      },
    ],
    education: [
      {
        institution_name: "Synthetic Institution",
        program_name: "Synthetic Program",
        completion_year: 2020,
      },
    ],
    privacy_acknowledged: true,
    information_accuracy_confirmed: true,
    privacy_disclosure_version: "synthetic-disclosure-v1",
    privacy_acknowledged_at: "2026-07-18T11:00:00Z",
    submitted_at: "2026-07-18T12:00:00Z",
    withdrawn_at: null,
    created_at: "2026-07-18T10:00:00Z",
    updated_at: "2026-07-18T12:00:00Z",
  },
  interview_status: null,
  interview_notes: null,
  interview_recorded_at: null,
  assigned_onboarding_plan_id: null,
  assigned_onboarding_at: null,
  created_at: "2026-07-18T12:00:00Z",
  updated_at: "2026-07-18T12:00:00Z",
};

function jsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(payload),
  } as Response;
}

async function openReview(detail: CandidateDetailResponse) {
  const requester = vi.fn(async () => jsonResponse(detail));
  const { CandidateReviewPipeline } = await import(
    "@/app/(admin)/admin/candidates/candidate-review-pipeline"
  );
  render(
    <CandidateReviewPipeline
      initialQueue={queue}
      initialPlans={[]}
      requester={requester}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: /review synthetic for mortgage agent, attempt 1/i,
    }),
  );
  await screen.findByRole("heading", { name: /submitted application/i });
}

describe("administrator candidate review detail", () => {
  it("shows the submitted questionnaire so a reviewer can actually review it", async () => {
    await openReview(submittedDetail);

    expect(
      screen.getByText("Synthetic interest statement shown to the reviewer."),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(
        "Synthetic relevant experience shown to the reviewer.",
      ),
    ).toHaveLength(1);
    expect(screen.getByText("+14165550100")).toBeInTheDocument();
    expect(screen.getByText("Toronto, Ontario, CA")).toBeInTheDocument();
    expect(screen.getByText("Phone", { selector: "dd" })).toBeInTheDocument();
    expect(screen.getByText("2027-01-04")).toBeInTheDocument();
    expect(
      screen.getByText(/employee or agent referral — referred by an existing/i),
    ).toBeInTheDocument();

    expect(screen.getByText("Synthetic Employer")).toBeInTheDocument();
    expect(screen.getByText("Synthetic Role")).toBeInTheDocument();
    expect(screen.getByText("Mar 2021 – Present")).toBeInTheDocument();
    expect(screen.getByText("Jan 2018 – Feb 2021")).toBeInTheDocument();
    expect(screen.getByText("Synthetic Institution")).toBeInTheDocument();
    expect(screen.getByText("2020")).toBeInTheDocument();

    expect(
      screen.getByText(/yes — synthetic-disclosure-v1/i),
    ).toBeInTheDocument();
  });

  it("states plainly when optional answers were not provided", async () => {
    await openReview({
      ...submittedDetail,
      application: {
        ...submittedDetail.application,
        preferred_name: null,
        phone: null,
        city: null,
        region: null,
        country_code: null,
        preferred_contact_method: null,
        available_from: null,
        referral_source: null,
        referral_detail: null,
        interest_statement: null,
        relevant_experience: null,
        employment: [],
        education: [],
      },
    });

    expect(
      screen.getByText(/no employment entries provided/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/no education entries provided/i),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Not provided").length).toBeGreaterThanOrEqual(
      4,
    );
  });
});
