/**
 * A player's name, with their team next to it in a Workshop Run with teams
 * (#1384). Pages that name a player use this, or {@link playerLabel} where only
 * text fits, such as a chart label, so the team shows the same way everywhere.
 * The scoreboard is the exception: its players' table has a Team column.
 */

/** A player's name as plain text: `name · team`, or the name alone. */
export function playerLabel(name: string, team: string | null): string {
    return team === null ? name : `${name} · ${team}`;
}

export function PlayerName({
    name,
    team,
}: {
    name: string;
    team: string | null;
}) {
    return (
        <>
            {name}
            {team !== null && (
                <span className="font-normal text-muted-foreground">
                    {" "}
                    · {team}
                </span>
            )}
        </>
    );
}
