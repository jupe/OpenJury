import IconButton from "./IconButton";

/**
 * A date and time field with its own button for emptying it: some phones'
 * pickers offer no way to clear a time once it is set. Label it with htmlFor.
 */
export default function DateTimeInput({ id, value, onChange, clearLabel, clearOnly = false }: {
  id: string;
  /** Local time as `YYYY-MM-DDTHH:mm`, or "" when not set. */
  value: string;
  onChange: (value: string) => void;
  clearLabel: string;
  /** The time can be removed but not changed. */
  clearOnly?: boolean;
}) {
  return (
    <div className="mt-1 flex items-center">
      <input
        id={id}
        type="datetime-local"
        value={value}
        disabled={clearOnly}
        onChange={(event) => onChange(event.target.value)}
        className="block w-full min-w-0 flex-1 rounded border border-slate-300 p-2 disabled:bg-slate-50"
      />
      {/* Stays focusable when there is nothing to remove, so using it does not lose the keyboard's place. */}
      <IconButton
        icon="remove"
        aria-label={clearLabel}
        aria-disabled={!value}
        className="-mr-3 aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
        onClick={() => { if (value) onChange(""); }}
      />
    </div>
  );
}
