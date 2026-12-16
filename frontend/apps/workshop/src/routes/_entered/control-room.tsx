/**
 * The control room (#1289): the dashboard shown on the projector, full screen
 * (F11), at `/app/control-room`. Anyone in the Run can open it, and players
 * reach it from a small button in the top bar.
 *
 * It renders outside the Workshop shell, since the projector has no use for a
 * top bar, but behind the gate that enters the Run. It opens its own socket, so
 * it follows the session and the room's prices live like every other Workshop
 * page.
 *
 * The page is a fixed 1920×1080 canvas, scaled as a whole to fit the window, so
 * its layout never changes. It is always dark: while it is open it puts the
 * document in the dark theme, so the app's facility colours are the dark ones,
 * and puts it back after.
 */

import { useForcedDark, useTheme } from "@energetica/ui/contexts/theme-context";
import { createFileRoute } from "@tanstack/react-router";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { ControlRoom } from "@/components/control-room/control-room";
import { THEME } from "@/components/control-room/theme";
import { useWorkshopSocket } from "@/hooks/use-workshop";
import {
    CANVAS_HEIGHT,
    CANVAS_WIDTH,
    canvasScale,
} from "@/lib/workshop-control-room";

export const Route = createFileRoute("/_entered/control-room")({
    component: ControlRoomPage,
    staticData: { title: "Control room" },
});

function ControlRoomPage() {
    useWorkshopSocket();
    useForcedDark();
    // The charts read the dark colours as they render, so wait for the theme.
    const dark = useTheme().resolvedTheme === "dark";
    return <FixedCanvas>{dark && <ControlRoom />}</FixedCanvas>;
}

/** The canvas, scaled to fit the window and centred in it. */
function FixedCanvas({ children }: { children: ReactNode }) {
    const ref = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({
        width: CANVAS_WIDTH,
        height: CANVAS_HEIGHT,
    });
    useLayoutEffect(() => {
        if (!ref.current) return;
        const observer = new ResizeObserver(([entry]) => {
            if (entry)
                setSize({
                    width: entry.contentRect.width,
                    height: entry.contentRect.height,
                });
        });
        observer.observe(ref.current);
        return () => observer.disconnect();
    }, []);
    const scale = canvasScale(size.width, size.height);
    return (
        <div
            ref={ref}
            className="fixed inset-0 overflow-hidden"
            style={{ background: THEME.bg }}
        >
            <div
                className="absolute origin-top-left"
                style={{
                    width: CANVAS_WIDTH,
                    height: CANVAS_HEIGHT,
                    left: (size.width - CANVAS_WIDTH * scale) / 2,
                    top: (size.height - CANVAS_HEIGHT * scale) / 2,
                    transform: `scale(${scale})`,
                }}
            >
                {children}
            </div>
        </div>
    );
}
