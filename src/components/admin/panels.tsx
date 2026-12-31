/**
 * The panels of the admin page.
 *
 * Kept in one file for the same reason `onboarding/steps.tsx` is: they are one screen's
 * worth of question groups and splitting them would mean three files that only ever get
 * read together.
 *
 * None of this decides who may see anything. Every read and write here is refused by RLS
 * for a non-admin, so a bug in the route cannot turn this into a leak — it can only show
 * an error.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Plus, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  approveRequest,
  declineRequest,
  draftApproved,
  draftInvite,
  fetchInviteRequests,
  fetchInvites,
  fetchSignupCounts,
  fetchSpend,
  fetchTrialFunnel,
  fetchTrialList,
  fetchTrialStats,
  formatCount,
  formatDay,
  inviteStatus,
  isPlausibleEmail,
  normalizeEmail,
  pendingRequests,
  presentSpend,
  removeInvite,
  requestStatus,
  revokedRequests,
  trialLinkControlsEnabled,
  type InviteRequest,
} from "@/lib/admin";
import { DAILY_ANALYSIS_LIMIT } from "@shared/meal-parse";
import { fetchAnalysisLimits } from "@/lib/calls";
import {
  fetchMailingList,
  mailingListSummary,
  syncMailingList,
  syncResultLine,
} from "@/lib/mailing-list";
import { createBroadcastDraft, fetchBroadcasts } from "@/lib/broadcasts";
import { Section } from "./Section";
import { TrialLinkControls } from "./TrialLinkControls";
import { useTrialLinks } from "./use-trial-links";

/** One error line, so every panel fails the same way. */
function PanelError({ message }: { message: string }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {message}
    </p>
  );
}

/**
 * What actually failed, in the database's own words.
 *
 * The trial card used to print one generic line for every failure, which hid a real bug
 * behind a message that read like an empty state. An admin needs the code to search for,
 * so it is shown rather than replaced with a friendlier sentence.
 */
function errorDetail(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

export function InviteList({ adminId }: { adminId: string }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [firstName, setFirstName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const invites = useQuery({ queryKey: ["admin-invites"], queryFn: fetchInvites });
  // The per-address link controls are off: neither email carries a /t/<token> any more. Passing no
  // addresses rather than fetching and hiding keeps the admin page from asking for links it will
  // not draw. See `trialLinkControlsEnabled`.
  const showTrialLinks = trialLinkControlsEnabled();
  const trialLinks = useTrialLinks(
    showTrialLinks ? (invites.data?.map((invite) => invite.email) ?? []) : [],
  );

  /**
   * One action, not two. The service drafts the email and adds the address in a single request,
   * in an order where a failure grants nobody access — so this page cannot leave the two out of
   * step, and there is no way to add someone here with no draft waiting for you in Gmail.
   */
  const add = useMutation({
    mutationFn: (input: { email: string; firstName: string }) =>
      draftInvite(input.email, input.firstName),
    onSuccess: (outcome) => {
      setDraft("");
      setFirstName("");
      setError(null);
      toast.success(
        outcome.alreadyInvited
          ? `Draft ready. ${outcome.email} was already on the list, so nothing changed there.`
          : `Draft ready for ${outcome.email}. Read it in Gmail, then send it.`,
      );
      void queryClient.invalidateQueries({ queryKey: ["admin-invites"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-trial-links"] });
    },
    onError: (caught: unknown) => {
      setError(caught instanceof Error ? caught.message : "Could not create the invite.");
    },
  });

  const remove = useMutation({
    mutationFn: removeInvite,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin-invites"] });
    },
    onError: (caught: unknown) => {
      setError(caught instanceof Error ? caught.message : "Could not remove that address.");
    },
  });

  const normalized = normalizeEmail(draft);
  const canAdd = isPlausibleEmail(draft) && firstName.trim() !== "" && !add.isPending;

  /**
   * The invitations that were taken away.
   *
   * A revoked request is not waiting for anything and is not in the list above, so it needs a home of
   * its own: the admin's question is "who did I remove, and do I want them back". Reading the same
   * query the pending card uses keeps the two from disagreeing about a row.
   */
  const removed = useQuery({
    queryKey: ["admin-invite-requests"],
    queryFn: fetchInviteRequests,
  });
  const removedRows = removed.isSuccess ? revokedRequests(removed.data) : [];

  const approveAgain = useMutation({
    mutationFn: (request: InviteRequest) => approveRequest(request.id),
    onSuccess: (_email, request) => {
      toast.success(`${request.email} can sign in again`);
      void queryClient.invalidateQueries({ queryKey: ["admin-invites"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-invite-requests"] });
    },
    onError: (caught: unknown) => {
      setError(caught instanceof Error ? caught.message : "Could not approve that address again.");
    },
  });

  const inviteCount = invites.isSuccess ? invites.data.length : 0;
  const signedUpCount = invites.isSuccess
    ? invites.data.filter((invite) => invite.signedUpAt !== null).length
    : 0;

  return (
    <Section
      id="invites"
      title={invites.isSuccess ? `Invites (${inviteCount})` : "Invites"}
      summary={
        invites.isSuccess
          ? `${signedUpCount} signed up so far, ${inviteCount - signedUpCount} still to arrive.`
          : "Who can sign in, and who is still waiting."
      }
    >
      <CardContent className="space-y-4">
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canAdd) return;
            add.mutate({ email: normalized, firstName: firstName.trim() });
          }}
        >
          <div className="flex gap-2">
            <Input
              value={firstName}
              onChange={(event) => setFirstName(event.target.value)}
              placeholder="First Name"
              autoComplete="off"
              aria-label="Their first name"
              className="w-1/3 min-w-24"
            />
            <Input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="name@example.com"
              inputMode="email"
              autoComplete="off"
              aria-label="Address to invite"
              className="flex-1"
            />
          </div>
          <Button type="submit" className="w-full rounded-full" disabled={!canAdd}>
            {add.isPending ? (
              <Loader2 className="mr-1 size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Plus className="mr-1 size-4" aria-hidden="true" />
            )}
            Draft the invite
          </Button>
          <p className="text-xs text-muted-foreground">
            Adds them to the invite list and leaves a draft in Gmail. It never sends.
          </p>
        </form>

        {draft !== "" && normalized !== draft && (
          // The rule the lookup uses, shown rather than applied silently, so it is obvious
          // what will be stored rather than a surprise on the list.
          <p className="text-xs text-muted-foreground">
            Will be stored as <span className="font-medium text-foreground">{normalized}</span>,
            because matching is case- and space-insensitive.
          </p>
        )}

        {error !== null && <PanelError message={error} />}

        {invites.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
        {invites.isError && (
          <PanelError
            message={
              invites.error instanceof Error
                ? invites.error.message
                : "Could not load the invite list."
            }
          />
        )}

        {invites.isSuccess && (
          <ul className="divide-y divide-border">
            {invites.data.map((invite) => {
              const status = inviteStatus(invite);
              return (
                <li key={invite.email} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{invite.email}</p>
                    <p className="text-xs text-muted-foreground">
                      {status.label} · added {formatDay(invite.createdAt, "UTC")}
                      {invite.addedBy !== null && ` by ${invite.addedBy}`}
                    </p>
                    {/* Somebody with an account would only be told to sign in, so no link. */}
                    {showTrialLinks && status.tone !== "joined" && (
                      <TrialLinkControls
                        email={invite.email}
                        firstName={null}
                        sent={trialLinks.get(invite.email)}
                      />
                    )}
                  </div>
                  <Badge variant={status.tone === "joined" ? "default" : "secondary"}>
                    {status.tone === "joined" ? "Signed up" : "Waiting"}
                  </Badge>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${invite.email}`}
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(invite.email)}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        {removedRows.length > 0 && (
          <div className="space-y-1">
            <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Removed
            </h3>
            <ul className="divide-y divide-border">
              {removedRows.map((request) => {
                const status = requestStatus(request);
                return (
                  <li key={request.id} className="flex items-center gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm">{request.email}</p>
                      <p className="text-xs text-muted-foreground">
                        Removed {formatDay(request.requestedAt, "UTC")}
                      </p>
                    </div>
                    <Badge variant="secondary" className="shrink-0 text-muted-foreground">
                      {status.label}
                    </Badge>
                    {/* Putting it back is the same approval as the first time: the RPC adds the
                        address to the list and marks the request approved. */}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="shrink-0 rounded-full"
                      disabled={approveAgain.isPending}
                      onClick={() => approveAgain.mutate(request)}
                    >
                      Approve again
                    </Button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          Removing an address stops a new sign-in. It does not sign anyone out, and it does not
          deactivate an account that already exists.
        </p>
      </CardContent>
    </Section>
  );
}

export function InviteRequestsPanel() {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  /**
   * A draft that failed while the approval itself went through.
   *
   * Kept apart from `error` because it is not a failed approval and must not read like one: the
   * person is on the list and can sign in, and the only thing missing is the email telling them.
   */
  const [draftFailure, setDraftFailure] = useState<{
    email: string;
    firstName: string;
    message: string;
  } | null>(null);

  const requests = useQuery({
    queryKey: ["admin-invite-requests"],
    queryFn: fetchInviteRequests,
  });

  const approve = useMutation({
    mutationFn: async (request: InviteRequest) => {
      // The approval comes first and stands on its own: `admin_approve_request` adds the address and
      // marks the row in one transaction. The draft is a courtesy that follows it, so a failure
      // there is reported without undoing anything.
      const email = await approveRequest(request.id);
      const firstName = request.firstName ?? "";
      // Approving something already approved drafts nothing. A second draft lands in Gmail as a
      // second message about the same person, which reads as a mistake, and there is exactly one
      // place that is supposed to draft again: the Retry button above.
      if (request.status === "approved") {
        return { email, firstName, draftError: null as string | null };
      }
      try {
        await draftApproved(email, firstName);
        return { email, firstName, draftError: null as string | null };
      } catch (caught) {
        return {
          email,
          firstName,
          draftError:
            caught instanceof Error ? caught.message : "Could not create the draft in Gmail.",
        };
      }
    },
    onSuccess: ({ email, firstName, draftError }) => {
      setError(null);
      setDraftFailure(draftError === null ? null : { email, firstName, message: draftError });
      if (draftError === null) toast.success(`${email} can now sign in`);
      void queryClient.invalidateQueries({ queryKey: ["admin-invite-requests"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-invites"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-trial-links"] });
    },
    onError: (caught: unknown) => {
      setError(caught instanceof Error ? caught.message : "Could not approve that request.");
    },
  });

  const decline = useMutation({
    mutationFn: (request: InviteRequest) => declineRequest(request.id),
    onSuccess: (_result, request) => {
      setError(null);
      toast.success(`Declined ${request.email}`);
      void queryClient.invalidateQueries({ queryKey: ["admin-invite-requests"] });
    },
    onError: (caught: unknown) => {
      setError(caught instanceof Error ? caught.message : "Could not decline that request.");
    },
  });

  const retryDraft = useMutation({
    mutationFn: (failure: { email: string; firstName: string }) =>
      draftApproved(failure.email, failure.firstName),
    onSuccess: (_draft, failure) => {
      setDraftFailure(null);
      toast.success(`Draft ready for ${failure.email}`);
    },
    onError: (caught: unknown, failure) => {
      setDraftFailure({
        ...failure,
        message: caught instanceof Error ? caught.message : "Could not create the draft in Gmail.",
      });
    },
  });

  const pending = requests.isSuccess ? pendingRequests(requests.data) : [];
  const showTrialLinks = trialLinkControlsEnabled();
  const pendingLinks = useTrialLinks(showTrialLinks ? pending.map((request) => request.email) : []);

  return (
    <Section
      id="pending"
      defaultOpen
      title={requests.isSuccess ? `Pending requests (${pending.length})` : "Pending requests"}
      summary={
        requests.isSuccess
          ? pending.length === 0
            ? "No requests are waiting."
            : `${pending.length} waiting for an approval or a decline.`
          : "Who has asked to join."
      }
    >
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">
          Recorded when somebody asks from the request page, or signs in with Google and is not on
          the list. One row per mailbox, so the same person asking again does nothing. An approval
          here adds the address and drafts the welcome email; a decline takes the request out of
          this list for good.
        </p>

        {error !== null && <PanelError message={error} />}

        {draftFailure !== null && (
          <div
            role="alert"
            className="space-y-2 rounded-xl border border-destructive/40 bg-destructive/5 p-3"
          >
            <p className="text-sm text-destructive">{draftFailure.message}</p>
            <p className="text-xs text-muted-foreground">
              {draftFailure.email} was approved and can sign in. Only the email is missing, so this
              can be tried again without touching the list.
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="rounded-full"
              disabled={retryDraft.isPending}
              onClick={() => retryDraft.mutate(draftFailure)}
            >
              Retry draft
            </Button>
          </div>
        )}

        {requests.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
        {requests.isError && <PanelError message="Could not load the requests." />}

        {requests.isSuccess && pending.length === 0 && (
          <p className="text-sm text-muted-foreground">Nobody is waiting.</p>
        )}

        {pending.length > 0 && (
          <ul className="divide-y divide-border">
            {pending.map((request) => (
              <li key={request.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  {/* The name first, because it is what the approval email will greet them by and
                      the one thing on this row that a person chose rather than typed. */}
                  <p className="truncate text-sm font-medium">
                    {request.firstName === null || request.firstName === ""
                      ? request.email
                      : request.firstName}
                  </p>
                  {request.firstName !== null && request.firstName !== "" && (
                    <p className="truncate text-xs text-muted-foreground">{request.email}</p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Asked {formatDay(request.requestedAt, "UTC")}
                  </p>
                  {request.fromTrial && (
                    <p className="text-xs font-medium text-muted-foreground">Trial: 10/10 used</p>
                  )}
                  {showTrialLinks && (
                    <TrialLinkControls
                      email={request.email}
                      firstName={request.firstName}
                      sent={pendingLinks.get(request.email)}
                    />
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    className="rounded-full"
                    disabled={approve.isPending || decline.isPending}
                    onClick={() => approve.mutate(request)}
                  >
                    <Check className="mr-1 size-3.5" aria-hidden="true" />
                    Approve
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="rounded-full"
                    disabled={approve.isPending || decline.isPending}
                    onClick={() => decline.mutate(request)}
                  >
                    Decline
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Section>
  );
}

export function SpendPanel({ viewerId }: { viewerId?: string }) {
  const spend = useQuery({ queryKey: ["admin-spend"], queryFn: fetchSpend });
  /**
   * The two ceilings, from the service that enforces them.
   *
   * Per row rather than one number, because an admin's own ceiling is not the ceiling of the people
   * in this list. A failure here falls back to the shared defaults, so the panel still renders.
   */
  const limits = useQuery({
    queryKey: ["analysis-limits"],
    queryFn: fetchAnalysisLimits,
    retry: false,
  });
  const limitFor = (userId: string): number => {
    if (limits.isSuccess) return userId === viewerId ? limits.data.admin : limits.data.daily;
    // Nobody else can reach this page, so the only account here that might be an admin is the reader.
    return DAILY_ANALYSIS_LIMIT;
  };

  const monthCalls = spend.isSuccess ? spend.data.reduce((sum, row) => sum + row.callsMonth, 0) : 0;

  return (
    <Section
      id="spend"
      title="Model spend"
      summary={
        spend.isSuccess ? `${formatCount(monthCalls)} calls this month.` : "Loading the figures."
      }
    >
      <CardContent className="space-y-4">
        <p className="text-xs text-muted-foreground">
          Tokens, not money. There is no price in here on purpose. A rate card would be wrong the
          first time it changed, and multiplying two numbers is easy enough.
        </p>

        {limits.isSuccess && limits.data.global !== undefined && (
          <GlobalDayBanner global={limits.data.global} />
        )}

        {spend.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
        {spend.isError && (
          <PanelError
            message={
              spend.error instanceof Error ? spend.error.message : "Could not load the figures."
            }
          />
        )}

        {spend.isSuccess && (
          <ul className="space-y-4">
            {spend.data.map((row) => {
              if (row.isTrial) {
                return (
                  <li key="trial" className="space-y-2 border-t border-border pt-3 first:border-0">
                    <p className="truncate text-sm font-medium">Trial</p>
                    <p className="text-xs text-muted-foreground">
                      {formatCount(row.callsToday)} today · {formatCount(row.callsMonth)} this month
                      · {formatCount(row.callsTotal)} all time · {formatCount(row.tokensTotal)}{" "}
                      tokens
                    </p>
                  </li>
                );
              }
              const shown = presentSpend(row, limitFor(row.userId ?? ""));
              return (
                <li
                  key={row.userId ?? row.email}
                  className="space-y-2 border-t border-border pt-3 first:border-0"
                >
                  <p className="truncate text-sm font-medium">{row.email}</p>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={shown.exhausted ? "text-sm text-destructive" : "text-sm"}>
                      {shown.exhausted && (
                        <TriangleAlert className="mr-1 inline size-3.5" aria-hidden="true" />
                      )}
                      {shown.today}
                    </span>
                    <span className="text-xs text-muted-foreground">{shown.lastUsed}</span>
                  </div>
                  <Progress value={shown.todayFraction * 100} aria-hidden="true" />
                  <p className="text-xs text-muted-foreground">
                    {shown.month} · {shown.total}
                  </p>
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer">Raw figures</summary>
                    <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-0.5 tabular-nums">
                      <dt>Today</dt>
                      <dd>{formatCount(row.callsToday)} calls</dd>
                      <dt>Month</dt>
                      <dd>
                        {formatCount(row.callsMonth)} calls · {formatCount(row.tokensMonth)} tokens
                      </dd>
                      <dt>All time</dt>
                      <dd>
                        {formatCount(row.callsTotal)} calls · {formatCount(row.tokensTotal)} tokens
                      </dd>
                      <dt>Resets</dt>
                      <dd>{formatDay(row.resetsToday, row.timeZone)}</dd>
                    </dl>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Section>
  );
}

/**
 * The mailing list: what the last run did, and a button to run it now.
 *
 * One line, because that is the whole question. The counts come from the database's state row,
 * written by the last run wherever it was started. The response to "Sync now" is four numbers and
 * never an address, and a failure shows the service's own sentence rather than a shrug.
 */
export function MailingListCard() {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ["admin-mailing-list"],
    queryFn: fetchMailingList,
    retry: false,
  });

  const sync = useMutation({
    mutationFn: syncMailingList,
    onSuccess: (result) => {
      setError(null);
      toast.success(syncResultLine(result));
      void queryClient.invalidateQueries({ queryKey: ["admin-mailing-list"] });
    },
    onError: (caught: unknown) => {
      setError(caught instanceof Error ? caught.message : "Could not sync the mailing list.");
    },
  });

  return (
    <Section
      id="mailing-list"
      title="Mailing list"
      summary={list.isSuccess ? mailingListSummary(list.data) : "Loading the mailing list figures."}
    >
      <CardContent className="space-y-3">
        {list.isPending && <p className="text-base text-muted-foreground">Loading...</p>}
        {list.isError && (
          <PanelError message={`Could not load the mailing list. ${errorDetail(list.error)}`} />
        )}
        <Button
          type="button"
          variant="outline"
          className="rounded-full text-base"
          disabled={sync.isPending}
          onClick={() => sync.mutate()}
        >
          {sync.isPending && <Loader2 className="animate-spin" />}
          Sync now
        </Button>

        <p className="text-base text-muted-foreground">
          Runs only when you press it, and at most once a minute. Nothing here sends an email; it
          keeps the contacts in Resend in step with who can use the app.
        </p>

        {error !== null && <PanelError message={error} />}
      </CardContent>
    </Section>
  );
}


/**
 * The broadcasts: every email in emails/, with the subject and preview its header carries,
 * and one button that creates a Resend DRAFT for it. Nothing on this card sends or
 * schedules an email; the draft is finished by hand in Resend. A draft with the same
 * name is flagged before you press the button, and the server refuses a second copy.
 */
export function BroadcastsCard() {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; url: string } | null>(null);

  const list = useQuery({
    queryKey: ["admin-broadcasts"],
    queryFn: fetchBroadcasts,
    retry: false,
  });

  const draft = useMutation({
    mutationFn: createBroadcastDraft,
    onSuccess: (result) => {
      setError(null);
      setCreated({ name: result.name, url: result.url });
      toast.success("Draft created");
      void queryClient.invalidateQueries({ queryKey: ["admin-broadcasts"] });
    },
    onError: (caught: unknown) => {
      setError(caught instanceof Error ? caught.message : "Could not create the draft.");
    },
  });

  return (
    <Section
      id="broadcasts"
      title="Broadcasts"
      summary={
        list.isSuccess
          ? list.data.emails.length + " emails ready to draft in Resend."
          : "Loading the broadcast emails."
      }
    >
      <CardContent className="space-y-4">
        {list.isPending && <p className="text-base text-muted-foreground">Loading...</p>}
        {list.isError && (
          <PanelError message={`Could not load the broadcasts. ${errorDetail(list.error)}`} />
        )}
        {list.isSuccess &&
          list.data.emails.map((email) => (
            <div key={email.name} className="space-y-2 rounded-xl border p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-semibold">{email.name}</p>
                {email.existingDraftId !== null && (
                  <span className="text-xs text-muted-foreground">
                    A draft named {email.name} already exists.
                  </span>
                )}
              </div>
              <p className="text-sm">{email.subject}</p>
              <p className="text-sm text-muted-foreground">{email.preview}</p>
              <Button
                type="button"
                variant="outline"
                className="rounded-full text-base"
                disabled={draft.isPending}
                onClick={() => draft.mutate(email.name)}
              >
                {draft.isPending && draft.variables === email.name && (
                  <Loader2 className="animate-spin" />
                )}
                Create draft in Resend
              </Button>
              {created?.name === email.name && (
                <p className="text-sm">
                  Draft created.{" "}
                  <a
                    href={created.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary underline"
                  >
                    Open the Resend broadcasts page
                  </a>
                </p>
              )}
            </div>
          ))}
        <p className="text-base text-muted-foreground">
          Creates a draft only. Nothing here sends or schedules an email.
        </p>
        {error !== null && <PanelError message={error} />}
      </CardContent>
    </Section>
  );
}

/**
 * The trial, in one card: today's scans against the daily budget, and how many
 * mailboxes have started a trial. The budget comes from the database's trial_settings,
 * returned by admin_trial_stats, so the card cannot drift from the number the
 * enforcing function reads.
 */
export function TrialCard() {
  const stats = useQuery({
    queryKey: ["admin-trial-stats"],
    queryFn: () => fetchTrialStats(),
    retry: false,
  });

  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");

  // A short wait, so typing an address is one request rather than one per keystroke.
  // 250ms is chosen, not measured: long enough for ordinary typing, short enough that
  // the list still feels live.
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const trials = useQuery({
    queryKey: ["admin-trial-list", term],
    queryFn: () => fetchTrialList(term),
    retry: false,
  });

  return (
    <Section
      id="trials"
      title="Trials"
      summary={
        stats.isSuccess
          ? `${stats.data.userCount} started, ${stats.data.scansToday} scans today.`
          : "Loading the trial figures."
      }
    >
      <CardContent className="space-y-3">
        {stats.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
        {stats.isError && (
          <PanelError message={`Could not load the trial figures. ${errorDetail(stats.error)}`} />
        )}
        {stats.isSuccess && (
          <>
            <p className="text-sm">
              {stats.data.scansToday} of {stats.data.budget} scans used today
            </p>
            <Progress
              value={Math.min(1, stats.data.scansToday / Math.max(1, stats.data.budget)) * 100}
              aria-hidden="true"
            />
            <p className="text-xs text-muted-foreground">
              {stats.data.userCount} trial{stats.data.userCount === 1 ? "" : "s"} recorded
            </p>
          </>
        )}

        <div className="space-y-2 border-t border-border pt-3">
          <div className="space-y-1">
            <h3 className="text-sm font-medium">Recent trials</h3>
            <p className="text-xs text-muted-foreground">
              The last 50, newest first. A trial keeps no meals and no photos, so this is the whole
              record.
            </p>
          </div>

          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by email, or anonymous"
            inputMode="email"
            autoComplete="off"
            aria-label="Search recent trials"
            className="text-base"
          />

          {trials.isPending && <p className="text-sm text-muted-foreground">Loading the trials…</p>}
          {trials.isError && (
            <PanelError message={`Could not load the trial list. ${errorDetail(trials.error)}`} />
          )}
          {trials.isSuccess && trials.data.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {term === "" ? "No trials yet." : "No trial matches that search."}
            </p>
          )}

          {trials.isSuccess && trials.data.length > 0 && (
            <ul className="divide-y divide-border">
              {trials.data.map((trial, index) => (
                <li
                  key={trial.email ?? "anonymous-" + trial.firstSeen + "-" + index}
                  className="space-y-0.5 py-2"
                >
                  <p className="truncate text-sm font-medium">{trial.email ?? "Anonymous"}</p>
                  <p className="text-xs text-muted-foreground">
                    {trial.source === "anonymous"
                      ? "Anonymous trial"
                      : trial.source === "link"
                        ? "/t/ link"
                        : "Email code"}{" "}
                    · Invited: {trial.invited ? "yes" : "no"} · {trial.scansUsed} of{" "}
                    {trial.scansLimit} scans
                  </p>
                  <p className="text-xs text-muted-foreground">
                    First seen {formatDay(trial.firstSeen, "UTC")} · Last active{" "}
                    {trial.lastActive === null ? "never" : formatDay(trial.lastActive, "UTC")}
                  </p>
                  {trial.source !== "anonymous" && (
                    <p className="text-xs text-muted-foreground">
                      Asked to join afterwards: {trial.requestedAfter ? "yes" : "no"}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Section>
  );
}

/**
 * The trial funnel: where visitors stop between opening /try and asking for an invite.
 *
 * Two columns rather than one because today's numbers are too small to read on their own and the
 * week's are too coarse to act on: the question is usually "did the thing I changed today move
 * the step I changed it for", and that needs both.
 *
 * The percentages are the panel's whole point, so they are signed and never clamped: the page's
 * two events are capped at 20 a day per hashed address while the service's six are not, and on a
 * shared network a later step can therefore outnumber an earlier one. That is a real reading of
 * these figures, not a bug to hide behind a 0%.
 */
export function FunnelCard() {
  const funnel = useQuery({
    queryKey: ["admin-trial-funnel"],
    queryFn: () => fetchTrialFunnel(7),
    retry: false,
  });

  const todayViews = funnel.isSuccess ? (funnel.data.steps[0]?.today ?? 0) : 0;
  const todayAnalysed = funnel.isSuccess ? (funnel.data.steps[1]?.today ?? 0) : 0;

  return (
    <Section
      id="funnel"
      title="Trial funnel"
      summary={
        funnel.isSuccess
          ? `${formatCount(todayViews)} /try views, ${formatCount(todayAnalysed)} analysed today.`
          : "Loading the funnel."
      }
    >
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">
          Counted anonymously: no address, no meal, no photo. The percentage after each step is what
          that step lost against the one above it, in the same column.
        </p>

        {funnel.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
        {funnel.isError && (
          <PanelError message={`Could not load the funnel. ${errorDetail(funnel.error)}`} />
        )}

        {funnel.isSuccess && (
          <>
            <table className="w-full text-sm tabular-nums">
              <caption className="sr-only">
                Trial funnel, today and the last {funnel.data.days} days
              </caption>
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th scope="col" className="py-1 font-normal">
                    Step
                  </th>
                  <th scope="col" className="py-1 text-right font-normal">
                    Today
                  </th>
                  <th scope="col" className="py-1 text-right font-normal">
                    {funnel.data.days} days
                  </th>
                </tr>
              </thead>
              <tbody>
                {funnel.data.steps.map((step, index) => (
                  <tr key={step.event} className="border-t border-border align-top">
                    <th scope="row" className="py-1.5 text-left font-normal">
                      {step.label}
                    </th>
                    <td className="py-1.5 text-right">
                      {formatCount(step.today)}
                      <DropOff value={step.dropToday} first={index === 0} />
                    </td>
                    <td className="py-1.5 text-right">
                      {formatCount(step.week)}
                      <DropOff value={step.dropWeek} first={index === 0} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
              {funnel.data.branches.map((branch) => (
                <div key={branch.event} className="col-span-2 flex justify-between gap-2">
                  <dt>{branch.label}</dt>
                  <dd className="tabular-nums">
                    {formatCount(branch.today)} today · {formatCount(branch.week)} in{" "}
                    {funnel.data.days} days
                  </dd>
                </div>
              ))}
            </dl>

            <p className="text-xs text-muted-foreground">
              A rise between two steps is real: the page reports its own two counts from the
              browser, capped at 20 a day per network, while the steps after them are counted by the
              service and are not.
            </p>
          </>
        )}
      </CardContent>
    </Section>
  );
}

/**
 * The loss after one step, as a small number under the count.
 *
 * Nothing is drawn for the first step, and nothing for a step whose predecessor had no visitors:
 * a percentage of nobody is a made-up figure, and "0%" would read as "everyone continued".
 */
function DropOff({ value, first }: { value: number | null; first: boolean }) {
  if (first || value === null) return null;
  return (
    <span className="block text-xs text-muted-foreground">
      {value < 0 ? `${Math.abs(value)}% more` : `${value}% lost`}
    </span>
  );
}

/**
 * How many accounts exist, for the top of the admin page.
 *
 * Three numbers and no identity: today, the last seven days, and the total. With sign-ups open
 * this is the card that answers "is anybody arriving", which the invite list used to answer and
 * no longer can, because most people who arrive were never invited.
 */
export function SignupsCard() {
  const counts = useQuery({ queryKey: ["admin-signup-counts"], queryFn: fetchSignupCounts });

  return (
    <Card>
      <CardContent className="py-4">
        <p className="text-sm font-medium">Sign-ups</p>
        <dl className="mt-2 grid grid-cols-3 gap-2 text-sm">
          {[
            { label: "Today", value: counts.data?.today },
            { label: "7 days", value: counts.data?.week },
            { label: "Total", value: counts.data?.total },
          ].map(({ label, value }) => (
            <div key={label} className="rounded-lg bg-muted/50 px-2 py-1">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="font-semibold">{value === undefined ? "…" : value}</dd>
            </div>
          ))}
        </dl>
        {counts.isError && (
          <p role="alert" className="mt-2 text-xs text-destructive">
            Could not read the counts.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Today, across everybody: the number the ceiling compares against.
 *
 * Above the per-account rows on purpose. The rows answer "who is spending", and this answers
 * "is there room left today", which is the only question whose answer stops every account at
 * once.
 */
function GlobalDayBanner({ global }: { global: { used: number; cap: number } }) {
  const full = global.used >= global.cap;

  return (
    <div
      className="rounded-xl border p-3 text-sm"
      style={{ borderColor: full ? "hsl(0 70% 45% / 0.4)" : undefined }}
    >
      <p className="flex items-baseline justify-between gap-2">
        <span className="text-muted-foreground">Today, all accounts</span>
        <span className="font-semibold">
          {global.used} of {global.cap}
        </span>
      </p>
      {full && (
        <p role="alert" className="mt-1 text-destructive">
          The day's ceiling is reached. Every analysis is refused until tomorrow, and trial scans
          are refused with them.
        </p>
      )}
    </div>
  );
}
