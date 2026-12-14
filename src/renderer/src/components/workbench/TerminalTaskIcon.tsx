import { LuChevronRight } from 'react-icons/lu'

export const TerminalTaskIcon = ({ running }: { running: boolean }) => (
  <span
    className="nc-terminal-icon"
    data-process-icon-kind="terminal"
    data-running={running}
    aria-hidden
  >
    <LuChevronRight size={12} strokeWidth={3} />
  </span>
)
