import { useCallback, useEffect, useRef, useState, type UIEvent } from "react";

import { fieldsApi } from "../../../services/api-client";

export interface RelationPickerOption {
  label: string;
  value: string;
  disabled?: boolean;
}

function mergeOptions(
  current: RelationPickerOption[],
  incoming: RelationPickerOption[],
  selectedValues: string[],
  append: boolean,
): RelationPickerOption[] {
  const merged = new Map<string, RelationPickerOption>();
  for (const option of current) {
    if (append || selectedValues.includes(option.value)) merged.set(option.value, option);
  }
  for (const option of incoming) merged.set(option.value, option);
  return [...merged.values()];
}

export function useRelationPickerOptions(
  fieldId: string,
  selectedOptions: RelationPickerOption[],
  enabled = true,
) {
  const [options, setOptions] = useState<RelationPickerOption[]>(selectedOptions);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState(false);
  const nextOffsetRef = useRef(0);
  const totalRef = useRef(0);
  const searchRef = useRef("");
  const requestIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<number | null>(null);
  const selectedValues = selectedOptions.map((option) => option.value).join("|");

  useEffect(() => {
    setOptions((current) => mergeOptions(current, selectedOptions, selectedValues.split("|").filter(Boolean), true));
  }, [selectedOptions, selectedValues]);

  const load = useCallback(async (search: string, append: boolean): Promise<void> => {
    if (!enabled) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    const offset = append ? nextOffsetRef.current : 0;
    if (!append) nextOffsetRef.current = 0;
    setLoading(true);
    setError(false);
    try {
      const response = await fieldsApi.relationOptions(
        fieldId,
        { search: search || undefined, limit: 50, offset },
        controller.signal,
      );
      if (requestId !== requestIdRef.current) return;
      const incoming = response.items.map((item) => ({
        label: item.label,
        value: item.recordId,
      }));
      setOptions((current) => mergeOptions(
        current,
        incoming,
        selectedValues.split("|").filter(Boolean),
        append,
      ));
      nextOffsetRef.current = response.offset + response.items.length;
      totalRef.current = response.total;
      searchRef.current = search;
    } catch (reason: unknown) {
      if (requestId !== requestIdRef.current || (reason instanceof DOMException && reason.name === "AbortError")) return;
      setError(true);
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, [enabled, fieldId, selectedValues]);

  useEffect(() => {
    if (!enabled) {
      abortRef.current?.abort();
      setLoading(false);
      return;
    }
    void load("", false);
    return () => {
      abortRef.current?.abort();
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    };
  }, [enabled, load]);

  const onSearch = useCallback((search: string): void => {
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      void load(search.trim(), false);
    }, 250);
  }, [load]);

  const onPopupScroll = useCallback((event: UIEvent<HTMLDivElement>): void => {
    const target = event.currentTarget;
    if (loading || nextOffsetRef.current >= totalRef.current) return;
    if (target.scrollTop + target.clientHeight < target.scrollHeight - 24) return;
    void load(searchRef.current, true);
  }, [load, loading]);

  return {
    error,
    loading,
    onPopupScroll,
    onSearch,
    options,
  };
}
