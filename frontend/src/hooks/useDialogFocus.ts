import { useRef } from 'react'
import { useFocusTrap } from './useFocusTrap'

export function useDialogFocus(onClose: () => void) {
  const ref = useRef<HTMLElement>(null)
  useFocusTrap(ref, onClose)
  return ref
}
