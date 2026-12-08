export const visibleRows = 4
const moveMs = 180
const fadeAfterMs = 600
const fadeMs = 300
const frameMs = 60

type Viewport = { first: number, thumb: number }
export type ResolveViewport = (key: string, selected: number, length: number) => Viewport
type List = { first: number, from: number, selected: number, movedAt: number, scrollAt: number }

export function firstVisibleRow(selected: number, length: number, previous = selected - 2) {
  const top = Math.min(previous, selected, length - visibleRows)
  return Math.max(0, top, selected - visibleRows + 1)
}

function position(list: List, now: number) {
  const time = Math.max(0, Math.min(1, (now - list.scrollAt) / moveMs))
  return list.first + (list.from - list.first) * (1 - time) ** 2
}

export function createListViewport() {
  const lists = new Map<string, List>()
  let active: string | undefined

  function reset() {
    lists.clear()
    active = undefined
  }

  function update<T>(now: number, draw: (resolve: ResolveViewport) => T) {
    let activeList: string | undefined
    let nextAt = Infinity
    const result = draw((key, selected, length) => {
      activeList = key
      let state = lists.get(key)
      const top = firstVisibleRow(selected, length, state?.first)
      if (!state || active !== key) {
        state = { first: top, from: top, selected, movedAt: now, scrollAt: now }
        lists.set(key, state)
      } else {
        if (state.selected !== selected || state.first !== top) state.movedAt = now
        state.selected = selected
        if (state.first !== top) {
          // Keep the new highlight inside the four-row viewport even after several detents
          const current = position(state, now)
          state.from = Math.max(0, Math.min(top + .3, Math.max(top - .3, current), length - visibleRows))
          state.first = top
          state.scrollAt = now
        }
      }

      const first = position(state, now)
      if (first !== state.first) nextAt = Math.min(nextAt, now + frameMs, state.scrollAt + moveMs)
      const faded = now - state.movedAt - fadeAfterMs
      if (length > visibleRows && faded < fadeMs) {
        nextAt = Math.min(nextAt, faded < 0 ? state.movedAt + fadeAfterMs : Math.min(now + frameMs, state.movedAt + fadeAfterMs + fadeMs))
      }
      return { first, thumb: 1 - Math.max(0, Math.min(1, faded / fadeMs)) }
    })
    active = activeList
    return { result, nextAt }
  }
  return { reset, update }
}
