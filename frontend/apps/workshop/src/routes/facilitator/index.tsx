/**
 * Facilitator settings page (#1020): the Run's seats (ADR-0012). Participants
 * take a seat with its code instead of logging in, so the facilitator creates a
 * seat per table, with a name and, in a Run with teams, a team, and hands out
 * its code. Renaming, deleting and changing seats, and printing their slips,
 * come with #1580. The console links here (#1018), and so does the lobby's
 * facilitator link.
 *
 * It renders outside the Workshop shell and its gate: the backend refuses its
 * calls to anyone but the facilitator.
 */

import { Button } from "@energetica/ui/components/button";
import {
    Card,
    CardContent,
    CardHeader,
    CardTitle,
} from "@energetica/ui/components/card";
import { InfoBanner } from "@energetica/ui/components/info-banner";
import { Input } from "@energetica/ui/components/input";
import { Label } from "@energetica/ui/components/label";
import { Spinner } from "@energetica/ui/components/spinner";
import {
    TypographyH2,
    TypographyMuted,
} from "@energetica/ui/components/typography";
import { createFileRoute } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";

import { FacilitatorHeader } from "@/components/facilitator-header";
import {
    useCreateSeat,
    useWorkshopSeats,
    useWorkshopSession,
    useWorkshopSocket,
} from "@/hooks/use-workshop";
import { getUserFriendlyError, isErrorType } from "@/lib/error-messages";

/** The longest seat name, as the backend allows (`SEAT_NAME_MAX_LENGTH`). */
const SEAT_NAME_MAX_LENGTH = 40;

export const Route = createFileRoute("/facilitator/")({
    component: FacilitatorPage,
    staticData: { title: "Facilitator" },
});

function FacilitatorPage() {
    // Each seat's first entry tells every open page, so the list shows who has arrived.
    useWorkshopSocket();
    return (
        <div className="flex min-h-svh flex-col">
            <FacilitatorHeader />
            <main className="flex-1 overflow-auto p-4 md:p-8">
                <div className="max-w-xl mx-auto">
                    <SeatsCard />
                </div>
            </main>
        </div>
    );
}

/** The Run's seats with their codes, and a form to create one. */
function SeatsCard() {
    const seats = useWorkshopSeats();
    const session = useWorkshopSession();

    let content;
    if (seats.isPending || session.isPending) {
        content = (
            <div className="flex justify-center py-6">
                <Spinner />
            </div>
        );
    } else if (seats.error || session.error) {
        content = (
            <InfoBanner variant="error">
                {getUserFriendlyError(seats.error ?? session.error)}
            </InfoBanner>
        );
    } else {
        const teams = session.data.teams?.map((team) => team.name) ?? null;
        content = (
            <div className="space-y-6">
                <CreateSeatForm teams={teams} />
                {seats.data.length === 0 ? (
                    <TypographyMuted>No seats yet.</TypographyMuted>
                ) : (
                    <table className="w-full text-sm">
                        <thead className="text-muted-foreground text-left">
                            <tr>
                                <th className="py-1 font-normal">Name</th>
                                {teams && (
                                    <th className="py-1 font-normal">Team</th>
                                )}
                                <th className="py-1 font-normal">Code</th>
                                <th className="py-1 font-normal">Entered</th>
                            </tr>
                        </thead>
                        <tbody>
                            {seats.data.map((seat) => (
                                <tr key={seat.seat_id} className="border-t">
                                    <td className="py-1">{seat.name}</td>
                                    {teams && (
                                        <td className="py-1">{seat.team}</td>
                                    )}
                                    <td className="py-1 font-mono tracking-wider">
                                        {seat.code}
                                    </td>
                                    <td className="py-1">
                                        {seat.entered ? "Yes" : "Not yet"}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>
        );
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle>
                    <TypographyH2>Seats</TypographyH2>
                </CardTitle>
                <TypographyMuted>
                    Participants play from seats, not accounts. Create one per
                    table and give it out: they type its code at{" "}
                    {window.location.origin}/app/seat, or open{" "}
                    {window.location.origin}/app/seat/ followed by the code.
                    Everyone at a table can use the same code.
                </TypographyMuted>
            </CardHeader>
            <CardContent>{content}</CardContent>
        </Card>
    );
}

/** Create a seat with a name, and in a Run with teams (`teams` not null) a team. */
function CreateSeatForm({ teams }: { teams: string[] | null }) {
    const [name, setName] = useState("");
    const [team, setTeam] = useState(teams?.[0] ?? "");
    const [nameError, setNameError] = useState<string | null>(null);
    const [generalError, setGeneralError] = useState<string | null>(null);
    const createSeat = useCreateSeat();

    const onSubmit = async (event: FormEvent) => {
        event.preventDefault();
        setNameError(null);
        setGeneralError(null);
        if (!name.trim()) return;
        try {
            await createSeat.mutateAsync({
                name: name.trim(),
                team: teams ? team : null,
            });
            setName("");
        } catch (err) {
            if (isErrorType(err, "WORKSHOP_SEAT_NAME_TAKEN")) {
                setNameError(getUserFriendlyError(err));
            } else {
                setGeneralError(getUserFriendlyError(err));
            }
        }
    };

    return (
        <form
            onSubmit={(event) => void onSubmit(event)}
            className="flex flex-col gap-3"
        >
            <div className="flex flex-wrap items-end gap-2">
                <div className="flex min-w-48 flex-1 flex-col gap-2">
                    <Label htmlFor="seat-name">Name on the scoreboard</Label>
                    <Input
                        id="seat-name"
                        value={name}
                        maxLength={SEAT_NAME_MAX_LENGTH}
                        aria-invalid={nameError !== null}
                        onChange={(event) => setName(event.target.value)}
                    />
                </div>
                {teams && (
                    <div className="flex flex-col gap-2">
                        <Label htmlFor="seat-team">Team</Label>
                        <select
                            id="seat-team"
                            value={team}
                            onChange={(event) => setTeam(event.target.value)}
                            className="h-9 rounded-md border bg-transparent px-3 text-sm"
                        >
                            {teams.map((teamName) => (
                                <option key={teamName} value={teamName}>
                                    {teamName}
                                </option>
                            ))}
                        </select>
                    </div>
                )}
                <Button
                    type="submit"
                    disabled={createSeat.isPending || !name.trim()}
                >
                    Create seat
                </Button>
            </div>
            {nameError && (
                <p className="text-sm text-destructive">{nameError}</p>
            )}
            {generalError && (
                <InfoBanner variant="error">{generalError}</InfoBanner>
            )}
        </form>
    );
}
