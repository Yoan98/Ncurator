import { t } from '../../i18n'
import { workbenchSelectors } from '../../testing/selectors'

type Props = {
  mode: 'review' | 'edit'
  active: boolean
  onSwitch?: () => void
  disabled?: boolean
}

export default function PreviewModeSwitch({ mode, active, onSwitch, disabled }: Props) {
  const labels = [
    t(($) => $.common.preview),
    mode === 'review' ? t(($) => $.workbench.review) : t(($) => $.common.edit)
  ]
  return (
    <div className="nc-preview-mode" role="group" aria-label={labels.join(' / ')}>
      {labels.map((label, index) => {
        const selected = active === (index === 1)
        const review = mode === 'review'
        return (
          <button
            type="button"
            key={label}
            aria-pressed={selected}
            disabled={disabled || !onSwitch}
            data-testid={
              review
                ? selected
                  ? workbenchSelectors.documentModeTag
                  : workbenchSelectors.documentModeToggle
                : undefined
            }
            aria-label={
              review && !selected
                ? active
                  ? t(($) => $.workbench.switchToPreview)
                  : t(($) => $.workbench.switchToReview)
                : label
            }
            onClick={selected ? undefined : onSwitch}
          >
            <span>{label}</span>
          </button>
        )
      })}
    </div>
  )
}
