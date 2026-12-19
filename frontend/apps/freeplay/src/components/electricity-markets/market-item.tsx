import {
    Card,
    CardContent,
    CardHeader,
    CardTitle,
} from "@energetica/ui/components/card";
import { cn } from "@energetica/ui/lib/utils";
import { PlugZap, Check, Lock } from "lucide-react";

import { useMyMarket } from "@/hooks/use-electricity-markets";
import { ElectricityMarket } from "@/types/electricity-markets";

interface MarketItemProps {
    market: ElectricityMarket;
    onClick: () => void;
}

/**
 * Compact market card for grid display. Shows minimal info: name, member count,
 * and current market indicator. Opens detail dialog on click.
 */
export function MarketItem({ market, onClick }: MarketItemProps) {
    const currentMarket = useMyMarket();
    const isCurrentMarket = currentMarket?.id === market.id;
    const isFull =
        !isCurrentMarket && market.member_ids.length >= market.member_limit;

    return (
        <Card
            className={cn(
                "cursor-pointer transition-all duration-200",
                "flex flex-col h-full relative",
                isFull ? "opacity-60" : "hover:border-primary hover:scale-105",
                isCurrentMarket && "border-primary bg-muted",
            )}
            onClick={onClick}
        >
            {/* Current market badge */}
            {isCurrentMarket && (
                <div className="absolute top-2 right-2 bg-primary text-primary-foreground rounded-full p-1">
                    <Check className="w-4 h-4" />
                </div>
            )}

            {/* Full badge */}
            {isFull && (
                <div className="absolute top-2 right-2 bg-muted-foreground text-background rounded-full p-1">
                    <Lock className="w-4 h-4" />
                </div>
            )}

            {/* Icon */}
            <CardContent className="flex justify-center">
                <div
                    className={cn(
                        "w-20 h-20 rounded-full flex items-center justify-center",
                        isCurrentMarket ? "bg-primary/20" : "bg-muted/50",
                    )}
                >
                    <PlugZap
                        className={cn(
                            "w-10 h-10",
                            isCurrentMarket
                                ? "text-fg-brand"
                                : "text-muted-foreground",
                        )}
                    />
                </div>
            </CardContent>

            {/* Market info */}
            <CardHeader className="text-center">
                <CardTitle className="text-base">{market.name}</CardTitle>
                <div className="flex items-center justify-center gap-1.5 text-sm text-muted-foreground">
                    <PlugZap className="w-4 h-4" />
                    <span>
                        {market.member_ids.length}/{market.member_limit}{" "}
                        {market.member_ids.length === 1 ? "member" : "members"}
                    </span>
                </div>
            </CardHeader>
        </Card>
    );
}
