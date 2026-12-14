import { createContext, useContext, useLayoutEffect } from 'react'
import type { FindTarget } from './findText'
export type Register = (target: FindTarget) => () => void
export const FindContext = createContext<Register | null>(null)
export function useFindTarget(target: FindTarget | null): boolean {
  const register = useContext(FindContext)
  useLayoutEffect(() => (target && register ? register(target) : undefined), [register, target])
  return Boolean(register)
}
