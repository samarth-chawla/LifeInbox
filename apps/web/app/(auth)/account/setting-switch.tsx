export function SettingSwitch({ labelId, enabled, disabled, onChange }: {
  labelId: string;
  enabled: boolean;
  disabled: boolean;
  onChange: () => void;
}) {
  return (
    <button type="button" role="switch" aria-checked={enabled} aria-labelledby={labelId}
      disabled={disabled} onClick={onChange}
      className="inline-flex shrink-0 items-center gap-2 rounded-full p-1 text-sm font-semibold text-muted disabled:opacity-60">
      <span aria-hidden="true">{enabled ? "On" : "Off"}</span>
      <span aria-hidden="true" className={`relative h-7 w-12 rounded-full border ${enabled ? "border-accent bg-accent" : "border-line bg-panel"}`}>
        <span className={`absolute top-0.5 size-5 rounded-full border border-line bg-white transition-[left] motion-reduce:transition-none ${enabled ? "left-6" : "left-0.5"}`} />
      </span>
    </button>
  );
}
