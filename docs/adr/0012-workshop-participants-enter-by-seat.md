# Workshop participants enter by seat, not by account

**Status:** accepted
**Date:** 2026-12-18
**Decided in:** #1577. **Amends:** ADR-0009. **Replaces:** the temporary accounts of #1383 and the
team setup script and credentials of #1385.

## Context

A lobby account is a lasting identity that one person uses across every Run on a server. Most
workshop participants do not fit that. They have no account, are unlikely to use one again, and
often share one computer: in the first workshop, two people sat at each computer and played as one.

So the accounts made for a workshop were throwaways, and several features existed only to manage
them: temporary accounts that expire (#1383), a script that generates accounts and printable
passwords (#1385), and the membership rows those accounts leave behind (#1340). Workshop teams were
stored in `instance.json`, which ADR-0010 retires, and the `runs` table has no field for them
(#1368). In local development, the lobby backend and the lobby frontend run only so that players can
log in (#1576).

## Decision

A workshop participant takes a **seat** instead of logging in to an account. A seat is a place in
one Workshop Run, shared by however many people sit at it. The Run owns its seats: they are stored in
the session's own state and go with it.

- **Entry.** The Run sets a random seat cookie for its own hostname only, and checks it itself. The
  lobby service never hears about seats. This amends ADR-0009, under which the lobby service resolves
  every session: it still resolves every _account_ session, but a Workshop Run resolves its own seats.
- **Creating seats.** A participant creates a seat through the **Run link**, which carries a token
  that the facilitator can open, close or replace. The facilitator can also create seats in advance.
  Either way, a seat gets a **Player** only once someone first enters it, so an unused seat does not
  count towards demand or unlock thresholds. A seat can be created whenever the Run link is open, even
  after the game has started.
- **Getting back in.** Each seat has a short code, such as `K7QF-2MXP`, used as a link
  (`/app/seat/K7QF-2MXP`) or typed in on the Run's entry page. The seat cookie lasts for the workshop, so
  closing the browser loses nothing. Codes are stored readable so that the facilitator can look any of
  them up. Several devices can use one seat at once. Attempts are not rate-limited (#1579): a code is
  8 characters from an alphabet of 31, about 40 bits, so guessing at 1,000 codes a second for a
  4-hour workshop against 50 seats has under a 0.1% chance of finding one.
- **Identity.** A seat is known by an id the Run gives it, starting at 1 and never reused. It
  replaces `account_id` in the session and the ballots. The seat's name replaces `username` wherever
  a name is shown. Seat ids start again in each new session, so the feedback database, which outlives
  sessions, keys each response by the session's own id and the seat id.
- **Names.** The participant types the seat's name in a field labelled "Name on the scoreboard",
  prefilled with a generated company name. Names are unique within the Run, ignoring case. Players can
  rename their seat until Round 1 starts, and only the facilitator can after that.
- **Teams.** A team is an optional group of seats, stored in the session. The facilitator names the
  teams, and participants pick one on arrival. Teams can be uneven, so the team score becomes the
  average of the scores of its seats that have a Player, times its bonus multiplier. A team with no
  Player has no score and ranks last. The facilitator can move a seat to another team until Round 1
  starts.
- **Misuse.** The facilitator can close or replace the Run link, delete a seat until Round 1 starts,
  and change a seat's code at any time, which signs out every device using the old one. A seat cannot
  be removed once Round 1 has started: what happens to a player taken out of a running market is a
  game-design question, left until it comes up.
- **The facilitator** keeps a lobby account and their facilitator grant (ADR-0004). When a browser
  holds both a lobby session and a seat cookie, the facilitator's session wins. A lobby session
  without a grant is ignored, and that person takes a seat like anyone else.
- **Access policy.** A Workshop Run's public or private policy no longer applies to players: a seat
  can be created only with the Run link's token and entered only with its code.
- **The lobby** lists a Workshop Run only for its facilitators, as a way into the console.
- **Old sessions.** A session saved with accounts is not converted. The new code refuses to load it
  with a clear message, and the change is deployed between workshops.
- **Local development.** A route that exists only in development signs the browser in as the
  facilitator, checked by the lobby service as in production. The Workshop bots create seats through
  the Run link. Each player gets its own `*.localhost` hostname so that its seat cookie stays separate.
  The Workshop stack then runs the lobby service, the Workshop backend and the Workshop frontend, with
  no lobby backend or lobby frontend.

### What goes

- Temporary accounts: the `expires_at` column, the daily clean-up, and the refusal of temporary
  accounts in freeplay.
- `scripts/lobby/setup-workshop-teams.py`, `workshop/team_setup.py` and the credentials file.
- Workshop teams in `instance.json`.
- Players' membership rows for Workshop Runs. Only the facilitator's grant remains.

The facilitator's slips page stays, and prints one slip per seat made in advance, with its name, team,
code and a QR code of its link, plus a sheet with the Run link's QR code.

## Considered options

- **Keep accounts, and log in with a code instead of a password.** The lobby service would exchange
  the code for a normal session, and `account_id`, the entry gate and ADR-0009 would stay as they are.
  Rejected: it hides the password but keeps a server-wide identity for someone who exists in one Run
  for one afternoon, along with the expiry, the membership rows and the dependence on the lobby.
- **Link a seat to a lobby account,** so that existing players could join a workshop with their own
  account. Deferred until there is a use case. A seat could gain an optional account later.
- **One link per seat only, created in advance.** This is closest to the old printed slips, but needs
  the headcount beforehand, and in a group chat everyone sees every link. Kept as a second way to
  create seats, not the only one.
- **Fixed team sizes with a summed score.** Unchanged scoring, but the facilitator must know the
  headcount and someone is left out when it does not divide evenly. With equal teams that have all
  entered, the average ranks teams the same as the sum.
- **A facilitator code instead of a facilitator account.** No accounts at all, but a leaked code hands
  over the session, nothing records who acted, and it adds a second way to grant the facilitator role
  beside ADR-0004's.
- **Convert sessions saved with accounts.** Players of a Run in progress would still lose their way
  in and need codes from the facilitator, so a migration would save little.

## Consequences

- A Workshop Run has two ways in: a seat for players and a lobby account for the facilitator.
- The seat cookie is host-only, so a seat cannot reach another Run. This is the per-subdomain
  isolation that ADR-0002 gave up for accounts. The ETHZ mirror serves one Run on one host and needs
  no special case.
- Seat codes are stored readable. Anyone who can read a Run's session file can enter its seats, which
  is acceptable for something that opens one seat in one Run.
- #1340 is left with only the facilitator's grant to clean up. #1470's question becomes one about
  freeplay and private Runs. #1368 no longer needs a place for teams in the `runs` table.
