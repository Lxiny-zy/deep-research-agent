import {
  Children,
  Fragment,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from './AppIcon'

export interface SelectOptionItem {
  value: string
  label: string
  shortLabel?: string
  group?: string
  disabled?: boolean
  meta?: string
  tags?: string[]
  warning?: string
  tone?: 'ready' | 'ok' | 'warn' | 'danger' | 'muted'
}

export interface SelectProps
  extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  options?: SelectOptionItem[]
  leadingIcon?: ReactNode
  placeholder?: string
  size?: 'sm' | 'md'
  menuMinWidth?: number
  menuMaxWidth?: number
  align?: 'start' | 'end'
  popoverHeader?: ReactNode
}

function flattenText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flattenText).join('')
  if (isValidElement(node)) {
    return flattenText((node.props as { children?: ReactNode }).children)
  }
  return ''
}

function parseOptionChildren(
  children: ReactNode,
  group?: string,
  acc: SelectOptionItem[] = [],
): SelectOptionItem[] {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return
    if (child.type === Fragment) {
      parseOptionChildren((child.props as { children?: ReactNode }).children, group, acc)
      return
    }
    if (child.type === 'optgroup') {
      const props = child.props as { label?: string; children?: ReactNode }
      parseOptionChildren(props.children, props.label ?? group, acc)
      return
    }
    if (child.type === 'option') {
      const props = child.props as {
        value?: string | number
        disabled?: boolean
        children?: ReactNode
      }
      const label = flattenText(props.children).replace(/\s+/g, ' ').trim()
      const value = props.value !== undefined ? String(props.value) : label
      acc.push({
        value,
        label,
        group,
        disabled: Boolean(props.disabled),
      })
    }
  })
  return acc
}

const LAYOUT_CLASS_EXCLUDE = new Set(['input', 'input-sm'])

export function Select({
  options,
  children,
  value,
  defaultValue,
  onChange,
  disabled,
  id,
  name,
  required,
  className = '',
  title,
  leadingIcon,
  placeholder,
  size,
  menuMinWidth = 200,
  menuMaxWidth = 440,
  align = 'start',
  popoverHeader,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
  ...restSelectProps
}: SelectProps): ReactElement {
  const listboxId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const nativeRef = useRef<HTMLSelectElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const items = useMemo<SelectOptionItem[]>(() => {
    if (options && options.length > 0) return options
    return parseOptionChildren(children)
  }, [options, children])

  const initialVal =
    defaultValue !== undefined ? String(defaultValue) : (items[0]?.value ?? '')
  const [uncontrolledValue, setUncontrolledValue] = useState<string>(initialVal)
  const currentValue = value !== undefined ? String(value) : uncontrolledValue

  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState<number>(-1)
  const [coords, setCoords] = useState<{
    top?: number
    bottom?: number
    left: number
    minWidth: number
    maxWidth: number
    maxHeight: number
  } | null>(null)

  const selectedIndex = useMemo(
    () => items.findIndex((item) => item.value === currentValue),
    [items, currentValue],
  )
  const selectedItem = selectedIndex >= 0 ? items[selectedIndex] : items[0]

  const isSmall =
    size === 'sm' || className.split(/\s+/).includes('input-sm')
  const extraClasses = className
    .split(/\s+/)
    .filter((token) => token && !LAYOUT_CLASS_EXCLUDE.has(token))
    .join(' ')

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger || typeof window === 'undefined') return
    const rect = trigger.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const margin = 12
    const gap = 6
    const effectiveMinWidth = Math.min(
      Math.max(Math.round(rect.width), menuMinWidth),
      vw - margin * 2,
    )
    const effectiveMaxWidth = Math.min(
      Math.max(effectiveMinWidth, menuMaxWidth),
      vw - margin * 2,
    )
    const spaceBelow = vh - rect.bottom - margin - gap
    const spaceAbove = rect.top - margin - gap
    const flipUp = spaceBelow < 220 && spaceAbove > spaceBelow
    const maxHeight = Math.max(140, Math.min(340, flipUp ? spaceAbove : spaceBelow))

    let left = align === 'end' ? rect.right - effectiveMinWidth : rect.left
    if (left + effectiveMinWidth > vw - margin) {
      left = vw - margin - effectiveMinWidth
    }
    if (left < margin) left = margin

    setCoords(
      flipUp
        ? {
            bottom: vh - rect.top + gap,
            left,
            minWidth: effectiveMinWidth,
            maxWidth: effectiveMaxWidth,
            maxHeight,
          }
        : {
            top: rect.bottom + gap,
            left,
            minWidth: effectiveMinWidth,
            maxWidth: effectiveMaxWidth,
            maxHeight,
          },
    )
  }, [align, menuMaxWidth, menuMinWidth])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
    const onViewportChange = () => updatePosition()
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
    return () => {
      window.removeEventListener('resize', onViewportChange)
      window.removeEventListener('scroll', onViewportChange, true)
    }
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (rootRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      setOpen(false)
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const activeEl = popoverRef.current?.querySelector<HTMLElement>(
      `[data-opt-index="${activeIndex}"]`,
    )
    activeEl?.scrollIntoView?.({ block: 'nearest' })
  }, [open, activeIndex])

  const commitValue = useCallback(
    (nextValue: string) => {
      if (value === undefined) {
        setUncontrolledValue(nextValue)
      }
      setOpen(false)
      triggerRef.current?.focus({ preventScroll: true })
      if (nextValue === currentValue) return
      if (onChange) {
        const native = nativeRef.current
        if (native) {
          const descriptor = Object.getOwnPropertyDescriptor(
            HTMLSelectElement.prototype,
            'value',
          )
          descriptor?.set?.call(native, nextValue)
        }
        const target =
          native ??
          (Object.assign(document.createElement('select'), {
            value: nextValue,
          }) as HTMLSelectElement)
        const syntheticEvent = {
          target,
          currentTarget: target,
          bubbles: true,
          cancelable: false,
          defaultPrevented: false,
          eventPhase: 2,
          isTrusted: false,
          nativeEvent: new Event('change', { bubbles: true }),
          isDefaultPrevented: () => false,
          isPropagationStopped: () => false,
          persist: () => {},
          preventDefault: () => {},
          stopPropagation: () => {},
          timeStamp: Date.now(),
          type: 'change',
        } as ChangeEvent<HTMLSelectElement>
        onChange(syntheticEvent)
      }
    },
    [currentValue, onChange, value],
  )

  const handleNativeChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      if (value === undefined) {
        setUncontrolledValue(event.target.value)
      }
      onChange?.(event)
    },
    [onChange, value],
  )

  const findEnabledIndex = useCallback(
    (start: number, step: 1 | -1): number => {
      if (items.length === 0) return -1
      let idx = start
      for (let count = 0; count < items.length; count++) {
        idx = (idx + step + items.length) % items.length
        if (!items[idx]?.disabled) return idx
      }
      return -1
    },
    [items],
  )

  const openMenu = useCallback(() => {
    if (disabled || items.length === 0) return
    const initial =
      selectedIndex >= 0 && !items[selectedIndex]?.disabled
        ? selectedIndex
        : findEnabledIndex(-1, 1)
    setActiveIndex(initial)
    setOpen(true)
  }, [disabled, findEnabledIndex, items, selectedIndex])

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    if (!open) {
      if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'Enter' ||
        event.key === ' '
      ) {
        event.preventDefault()
        openMenu()
      }
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((cur) => findEnabledIndex(cur, 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((cur) => findEnabledIndex(cur, -1))
    } else if (event.key === 'Home') {
      event.preventDefault()
      setActiveIndex(findEnabledIndex(-1, 1))
    } else if (event.key === 'End') {
      event.preventDefault()
      setActiveIndex(findEnabledIndex(0, -1))
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      const chosen = items[activeIndex]
      if (chosen && !chosen.disabled) {
        commitValue(chosen.value)
      }
    } else if (event.key === 'Tab') {
      setOpen(false)
    }
  }

  const displayLabel =
    selectedItem?.shortLabel ?? selectedItem?.label ?? placeholder ?? ''
  const idOnTrigger = Boolean(id && ariaLabel)

  return (
    <div
      ref={rootRef}
      className={`ui-select${isSmall ? ' is-sm' : ''}${open ? ' is-open' : ''}${disabled ? ' is-disabled' : ''}${extraClasses ? ` ${extraClasses}` : ''}`}
    >
      <select
        {...restSelectProps}
        ref={nativeRef}
        id={idOnTrigger ? undefined : id}
        name={name}
        required={required}
        disabled={disabled}
        tabIndex={-1}
        className="ui-select-native"
        aria-hidden={open || undefined}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        value={currentValue}
        onChange={handleNativeChange}
        onFocus={() => triggerRef.current?.focus({ preventScroll: true })}
      >
        {children ??
          items.map((opt) => (
            <option key={opt.value} value={opt.value} disabled={opt.disabled}>
              {opt.label}
            </option>
          ))}
      </select>

      <button
        ref={triggerRef}
        id={idOnTrigger ? id : undefined}
        type="button"
        className={`ui-select-trigger${isSmall ? ' is-sm' : ''}${open ? ' is-open' : ''}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        title={title ?? selectedItem?.label ?? displayLabel}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={handleTriggerKeyDown}
      >
        {leadingIcon && (
          <span className="ui-select-leading" aria-hidden="true">
            {leadingIcon}
          </span>
        )}
        {selectedItem?.tone && (
          <span
            className={`ui-select-dot is-${selectedItem.tone}`}
            aria-hidden="true"
          />
        )}
        <span
          className="ui-select-label"
          aria-hidden={!ariaLabel ? 'true' : undefined}
        >
          {displayLabel}
        </span>
        <AppIcon
          name="chevron-down"
          size={14}
          className="ui-select-caret"
          aria-hidden="true"
        />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel ?? '选项列表'}
            className="ui-select-popover"
            style={
              coords
                ? {
                    top: coords.top !== undefined ? `${coords.top}px` : undefined,
                    bottom:
                      coords.bottom !== undefined ? `${coords.bottom}px` : undefined,
                    left: `${coords.left}px`,
                    minWidth: `${coords.minWidth}px`,
                    maxWidth: `${coords.maxWidth}px`,
                  }
                : undefined
            }
          >
            {popoverHeader && (
              <div className="ui-select-popover-head">{popoverHeader}</div>
            )}
            <div
              className="ui-select-list"
              style={
                coords ? { maxHeight: `${coords.maxHeight}px` } : undefined
              }
            >
              {items.map((item, idx) => {
                const isSelected = item.value === currentValue
                const isActive = idx === activeIndex
                const prevGroup = idx > 0 ? items[idx - 1]?.group : undefined
                const showGroup = Boolean(item.group && item.group !== prevGroup)
                return (
                  <Fragment key={`${item.value}-${idx}`}>
                    {showGroup && (
                      <div className="ui-select-group-label" role="presentation">
                        {item.group}
                      </div>
                    )}
                    <div
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={item.disabled || undefined}
                      data-opt-index={idx}
                      className={`ui-select-option${isSelected ? ' is-selected' : ''}${isActive ? ' is-active' : ''}${item.disabled ? ' is-disabled' : ''}${item.tags?.length || item.warning ? ' is-rich' : ''}`}
                      onPointerEnter={() => {
                        if (!item.disabled) setActiveIndex(idx)
                      }}
                      onMouseDown={(event) => {
                        event.preventDefault()
                      }}
                      onClick={() => {
                        if (!item.disabled) commitValue(item.value)
                      }}
                    >
                      <div className="ui-select-option-main">
                        <div className="ui-select-option-title">
                          {item.tone && (
                            <span
                              className={`ui-select-dot is-${item.tone}`}
                              aria-hidden="true"
                            />
                          )}
                          <span className="ui-select-option-text">
                            {item.label}
                          </span>
                        </div>
                        <div className="ui-select-option-aside">
                          {item.meta && (
                            <span className="ui-select-option-meta">
                              {item.meta}
                            </span>
                          )}
                          {isSelected && (
                            <AppIcon
                              name="check"
                              size={14}
                              className="ui-select-check"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                      </div>
                      {item.tags && item.tags.length > 0 && (
                        <div className="ui-select-option-tags">
                          {item.tags.map((tag) => (
                            <span key={tag} className="ui-select-tag">
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                      {item.warning && (
                        <div className="ui-select-option-warn">
                          {item.warning}
                        </div>
                      )}
                    </div>
                  </Fragment>
                )
              })}
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}

export default Select
