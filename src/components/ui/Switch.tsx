/** A switch (like in iOS). In a row with a <label> the row itself gives the name; on its own — pass label. */
export function Switch({ on, busy, disabled, onChange, label }: { on: boolean; busy?: boolean; disabled?: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-busy={busy || undefined}
      disabled={disabled}
      className={`switch ${on ? 'is-on' : ''} ${busy ? 'is-busy' : ''}`}
      onClick={(e) => {
        e.stopPropagation()
        if (!busy) onChange(!on)
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <span className="switch-knob" />
    </button>
  )
}
