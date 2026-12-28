export default function CheckoutReminder({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm leading-5 text-[#525d56]">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={event => onChange(event.currentTarget.checked)}
        className="size-4 shrink-0 accent-[#1f6b4e]"
      />
      Email me one reminder if I leave checkout unfinished.
    </label>
  );
}
