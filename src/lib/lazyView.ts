import { createElement, useEffect, useReducer, type ComponentType } from "react";

/** A view whose code loads apart from the page; `preload` fetches it ahead of its first render. */
export type LazyView = ComponentType & { preload: () => Promise<void> };

/**
 * A view kept in a chunk of its own, loaded by `preload` or by its first render. Once loaded it renders at once; before that it
 * renders nothing and draws itself as the chunk arrives. Not React.lazy: a Suspense boundary holds the loaded view back until 300 ms
 * after its fallback showed, and this component stays the same one throughout, so a crossfade around it is not restarted. A failed
 * load rejects (the page's crash log records it) and is tried again by the next preload or mount.
 */
export function lazyView(load: () => Promise<ComponentType>): LazyView {
  let view: ComponentType | null = null;
  let pending: Promise<void> | null = null;
  const preload = () =>
    (pending ??= load().then(
      (loaded) => void (view = loaded),
      (error: unknown) => {
        pending = null;
        throw error;
      },
    ));
  function LazyView() {
    const [, loaded] = useReducer((n: number) => n + 1, 0);
    // What this render draws: the code can arrive before the effect runs, and an effect that read `view` then would not redraw.
    const drawn = view;
    useEffect(() => {
      if (drawn) return;
      let live = true;
      void preload().then(() => live && loaded());
      return () => void (live = false);
    }, [drawn]);
    return drawn && createElement(drawn);
  }
  return Object.assign(LazyView, { preload });
}
