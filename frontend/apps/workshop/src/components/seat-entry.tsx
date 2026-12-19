/**
 * How a participant takes their seat (ADR-0012): they type its code, such as
 * `K7QF-2MXP`, from their slip, or follow its link, which fills it in. The
 * facilitator logs in at the lobby instead, so the page links there too.
 */

import { lobbyLoginHref } from "@energetica/core/instances";
import { Button } from "@energetica/ui/components/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@energetica/ui/components/card";
import { InfoBanner } from "@energetica/ui/components/info-banner";
import { Input } from "@energetica/ui/components/input";
import { Label } from "@energetica/ui/components/label";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { useEnterSeat } from "@/hooks/use-workshop";
import { getUserFriendlyError, isErrorType } from "@/lib/error-messages";

/**
 * The seat code form. With `code`, from a seat's link, it takes the seat
 * straight away and shows the form only if the code is refused.
 */
export function SeatEntry({ code }: { code?: string }) {
    const [typed, setTyped] = useState(code ?? "");
    const [codeError, setCodeError] = useState<string | null>(null);
    const [generalError, setGeneralError] = useState<string | null>(null);
    const enterSeat = useEnterSeat();
    const navigate = useNavigate();
    const triedLink = useRef(false);

    const take = async (seatCode: string) => {
        setCodeError(null);
        setGeneralError(null);
        try {
            await enterSeat.mutateAsync(seatCode.trim());
            // Once in the seat, the home enters the Run and lands on the page for where the session is.
            void navigate({ to: "/", replace: true });
        } catch (err) {
            if (isErrorType(err, "WORKSHOP_NO_SUCH_SEAT")) {
                setCodeError(getUserFriendlyError(err));
            } else {
                setGeneralError(getUserFriendlyError(err));
            }
        }
    };

    useEffect(() => {
        if (code === undefined || triedLink.current) return;
        triedLink.current = true;
        void take(code);
        // Taken once, for the code in the link.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [code]);

    const onSubmit = (event: FormEvent) => {
        event.preventDefault();
        if (typed.trim()) void take(typed);
    };

    return (
        <div className="flex min-h-svh items-center justify-center p-4">
            <Card className="w-full max-w-sm">
                <CardHeader>
                    <CardTitle>Take your seat</CardTitle>
                    <CardDescription>
                        Enter the seat code on your slip. Everyone at your table
                        can use the same code.
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    <form onSubmit={onSubmit} className="flex flex-col gap-4">
                        <div className="flex flex-col gap-2">
                            <Label htmlFor="seat-code">Seat code</Label>
                            <Input
                                id="seat-code"
                                value={typed}
                                onChange={(event) =>
                                    setTyped(event.target.value)
                                }
                                placeholder="K7QF-2MXP"
                                autoComplete="off"
                                autoCapitalize="characters"
                                spellCheck={false}
                                className="font-mono tracking-wider"
                                aria-invalid={codeError !== null}
                            />
                            {codeError && (
                                <p className="text-sm text-destructive">
                                    {codeError}
                                </p>
                            )}
                        </div>
                        {generalError && (
                            <InfoBanner variant="error">
                                {generalError}
                            </InfoBanner>
                        )}
                        <Button type="submit" disabled={enterSeat.isPending}>
                            Enter
                        </Button>
                        <a
                            href={lobbyLoginHref()}
                            className="text-muted-foreground text-center text-sm underline-offset-4 hover:underline"
                        >
                            Facilitator? Log in
                        </a>
                    </form>
                </CardContent>
            </Card>
        </div>
    );
}
