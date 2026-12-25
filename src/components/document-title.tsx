"use client";

import { useEffect } from "react";

/**
 * For the one page that cannot export metadata. not-found.tsx is rendered
 * under the root layout's default title, and a second <title> in the body
 * loses to it, so the tab is corrected from the browser instead. Next already
 * marks the response noindex, so no crawler needs the better title.
 *
 * Setting it once is not enough: the metadata boundary finishes rendering
 * after this effect and writes the default back into the <title> element.
 * So the title is held until the page unmounts.
 */
export function DocumentTitle({ title }: { title: string }) {
  useEffect(() => {
    const apply = () => {
      if (document.title !== title) document.title = title;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [title]);
  return null;
}
