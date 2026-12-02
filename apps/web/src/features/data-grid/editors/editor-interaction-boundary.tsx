"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";

interface EditorInteractionBoundaryValue {
  getPopupContainer(): HTMLElement;
}

const EditorInteractionBoundaryContext = createContext<EditorInteractionBoundaryValue | null>(null);

export function useEditorPopupContainer(): ((trigger: HTMLElement) => HTMLElement) | undefined {
  const boundary = useContext(EditorInteractionBoundaryContext);
  return boundary ? () => boundary.getPopupContainer() : undefined;
}

export function EditorInteractionBoundary({
  editing,
  rootRef,
  onOutside,
  children,
}: {
  editing: boolean;
  rootRef: RefObject<HTMLElement | null>;
  onOutside(): void;
  children: ReactNode;
}) {
  const [popupContainer] = useState<HTMLElement | null>(() => {
    if (typeof document === "undefined") return null;
    const container = document.createElement("div");
    container.dataset.editorPopupOwner = "true";
    return container;
  });
  const getPopupContainer = useCallback(() => popupContainer ?? document.body, [popupContainer]);
  useEffect(() => {
    if (!popupContainer) return undefined;
    document.body.appendChild(popupContainer);
    return () => popupContainer.remove();
  }, [popupContainer]);
  useEffect(() => {
    if (!editing) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      const root = rootRef.current?.querySelector("[data-editing='true']");
      if (root?.contains(target) || popupContainer?.contains(target)) return;
      const editor = root?.querySelector<HTMLElement>("textarea, input, [contenteditable='true']");
      if (editor && document.activeElement === editor) {
        editor.blur();
        return;
      }
      onOutside();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [editing, onOutside, popupContainer, rootRef]);
  const value = useMemo(() => ({ getPopupContainer }), [getPopupContainer]);
  return <EditorInteractionBoundaryContext.Provider value={value}>{children}</EditorInteractionBoundaryContext.Provider>;
}
