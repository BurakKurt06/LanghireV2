/** Grey placeholder shapes in the layout of what is loading (instead of a spinner on its own). */
interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className = "" }: SkeletonProps) {
  return <div className={`animate-pulse rounded-lg bg-secondary ${className}`} />;
}

/** A page header, a row of stat cards and a few content blocks. */
export function PageSkeleton({ cards = 4, rows = 3 }: { cards?: number; rows?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading" data-testid="page-skeleton">
      <Skeleton className="h-8 w-56 mb-2" />
      <Skeleton className="h-4 w-80 mb-6" />
      {cards > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          {Array.from({ length: cards }, (_, i) => <Skeleton key={i} className="h-24" />)}
        </div>
      )}
      <div className="space-y-3">
        {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-28" />)}
      </div>
    </div>
  );
}

/** A list of cards (jobs, questions, runs). */
export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading" data-testid="list-skeleton" className="space-y-3">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="card">
          <Skeleton className="h-5 w-2/3 mb-2" />
          <Skeleton className="h-4 w-1/3" />
        </div>
      ))}
    </div>
  );
}
