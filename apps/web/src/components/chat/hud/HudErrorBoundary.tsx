import { T } from "gt-react";
import { AlertTriangleIcon, RotateCcwIcon } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";

import { cn } from "~/lib/utils";

interface HudErrorBoundaryProps {
  readonly children: ReactNode;
  readonly label?: string;
  readonly className?: string;
}

interface HudErrorBoundaryState {
  readonly hasError: boolean;
}

export class HudErrorBoundary extends Component<HudErrorBoundaryProps, HudErrorBoundaryState> {
  override state: HudErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): HudErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.warn("[ChatSessionHud] recovered from render error:", error, info.componentStack);
  }

  private readonly handleRetry = () => {
    this.setState({ hasError: false });
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div
        role="status"
        className={cn(
          "flex items-center justify-between gap-2 border-b border-border/50 bg-background/80 px-3 py-1.5 text-xs text-muted-foreground",
          this.props.className,
        )}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
          <AlertTriangleIcon className="size-3.5 shrink-0 text-warning-foreground" aria-hidden />
          <span className="truncate">{this.props.label ?? <T>HUD pausado por erro</T>}</span>
        </span>
        <button
          type="button"
          onClick={this.handleRetry}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-foreground/85 outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <RotateCcwIcon className="size-3" aria-hidden />
          <T>Tentar novamente</T>
        </button>
      </div>
    );
  }
}
