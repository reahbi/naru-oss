import { Loader2, RotateCcw } from 'lucide-react';

import { Button } from '@/shared/ui';

type ShellConnectionOverlayProps = {
  mode: 'loading' | 'connect' | 'connecting';
  description: string;
  loadingLabel: string;
  connectLabel: string;
  connectTitle: string;
  connectingLabel: string;
  onConnect: () => void;
};

/** Rendered by Shell on top of the terminal to show connect/loading state until the shell session is live. */
export default function ShellConnectionOverlay({
  mode,
  description,
  loadingLabel,
  connectLabel,
  connectTitle,
  connectingLabel,
  onConnect,
}: ShellConnectionOverlayProps) {
  if (mode === 'loading') {
    return (
      <div className="absolute inset-0 z-20 flex items-center justify-center bg-card/90">
        <div className="inline-flex items-center gap-2 text-sm font-medium text-foreground">
          <Loader2 className="h-4 w-4 animate-spin text-blue-600 dark:text-blue-300" aria-hidden="true" />
          <span>{loadingLabel}</span>
        </div>
      </div>
    );
  }

  if (mode === 'connect') {
    return (
      <div className="absolute inset-0 z-20 flex items-center justify-center bg-card/90 p-6">
        <div className="flex w-full max-w-md flex-col items-center gap-3 text-center">
          {/* naru: the app's own primary button, so the overlay reads as part of the tab in every look. */}
          <Button
            type="button"
            onClick={onConnect}
            className="pointer-events-auto w-full max-w-xs"
            title={connectTitle}
          >
            <RotateCcw aria-hidden="true" />
            <span className="min-w-0 truncate">{connectLabel}</span>
          </Button>
          <p className="max-w-md break-words px-2 text-sm leading-6 text-muted-foreground">{description}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-card/90 p-6">
      <div className="flex w-full max-w-md flex-col items-center gap-3 text-center">
        <div className="flex items-center justify-center gap-3 text-yellow-700 dark:text-yellow-300">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
          <span className="text-base font-medium">{connectingLabel}</span>
        </div>
        <p className="max-w-md break-words px-2 text-sm leading-6 text-muted-foreground">{description}</p>
      </div>
    </div>
  );
}
