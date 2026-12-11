import { SHOW_MORE_STEP } from "../../hooks/useShowMore";

/** The button under a long list: shows the next rows (nothing when every row is shown). */
export default function ShowMoreButton({ hidden, onClick }: { hidden: number; onClick: () => void }) {
  if (hidden <= 0) return null;
  return (
    <button type="button" onClick={onClick} className="btn-secondary w-full justify-center mt-3">
      Show {Math.min(hidden, SHOW_MORE_STEP)} more ({hidden} not shown)
    </button>
  );
}
