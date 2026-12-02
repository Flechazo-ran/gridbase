"use client";

import type {
  BatchWriteRecordsResponse,
  RecordQueryRequest,
  RecordData,
  TableRecordDto,
} from "@internal-multitable/shared";
import { useCallback, useEffect, useRef, useState } from "react";

import { recordsApi } from "../../../services/api-client";

export const GRID_PAGE_SIZE = 200;

interface MergeRecordOptions {
  clearedFieldIds?: readonly string[];
}

export function useTableRecords(
  tableId: string,
  query: string | RecordQueryRequest,
  enabled = true,
) {
  const [records, setRecords] = useState<TableRecordDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);

  const load = useCallback(
    async (offset: number, replace: boolean): Promise<void> => {
      if (!enabled || !tableId) return;
      const requestGeneration = generation.current;
      if (replace) {
        controller.current?.abort();
        controller.current = new AbortController();
        setLoading(true);
        setError(null);
      } else {
        if (loadingMoreRef.current) return;
        loadingMoreRef.current = true;
        setLoadingMore(true);
      }
      try {
        const response = typeof query === "string"
          ? await recordsApi.list(
            tableId,
            { limit: GRID_PAGE_SIZE, offset, search: query },
            controller.current?.signal,
          )
          : await recordsApi.query(
            tableId,
            { ...query, limit: GRID_PAGE_SIZE, offset },
            controller.current?.signal,
          );
        if (requestGeneration !== generation.current) return;
        setTotal(response.total);
        setRecords((current) => (replace ? response.items : [...current, ...response.items]));
      } catch (requestError: unknown) {
        if (requestError instanceof DOMException && requestError.name === "AbortError") return;
        if (requestGeneration === generation.current) setError(requestError);
      } finally {
        if (requestGeneration === generation.current) {
          setLoading(false);
          setLoadingMore(false);
          loadingMoreRef.current = false;
        }
      }
    },
    [enabled, query, tableId],
  );

  useEffect(() => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = new AbortController();
    setRecords([]);
    setTotal(0);
    if (!enabled) {
      setLoading(false);
      setError(null);
      return () => controller.current?.abort();
    }
    void load(0, true);
    return () => controller.current?.abort();
  }, [enabled, load, query, tableId]);

  const loadMore = useCallback(() => {
    if (!loading && !loadingMore && records.length < total) {
      void load(records.length, false);
    }
  }, [load, loading, loadingMore, records.length, total]);

  const refresh = useCallback(async (): Promise<void> => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = new AbortController();
    await load(0, true);
  }, [load]);

  const replaceRecord = useCallback((record: TableRecordDto) => {
    setRecords((current) =>
      current.map((candidate) => (candidate.id === record.id ? record : candidate)),
    );
  }, []);

  const mergeRecord = useCallback((record: TableRecordDto, options: MergeRecordOptions = {}) => {
    const clearedFieldIds = new Set(options.clearedFieldIds);
    setRecords((current) => current.map((candidate) => {
      if (candidate.id !== record.id) return candidate;
      const data = { ...candidate.data };
      for (const fieldId of clearedFieldIds) delete data[fieldId];
      for (const [fieldId, value] of Object.entries(record.data)) {
        if (value !== null) data[fieldId] = value;
      }
      return {
        ...candidate,
        ...record,
        data,
        relationDisplay: record.relationDisplay ?? candidate.relationDisplay,
        formulaErrors: record.formulaErrors ?? candidate.formulaErrors,
        computedAccess: record.computedAccess ?? candidate.computedAccess,
        computedErrors: record.computedErrors ?? candidate.computedErrors,
      };
    }));
  }, []);

  const appendRecord = useCallback((record: TableRecordDto) => {
    setRecords((current) => [...current, record]);
    setTotal((current) => current + 1);
  }, []);

  const applyBatch = useCallback((response: BatchWriteRecordsResponse) => {
    const updated = new Map(response.updated.map((record) => [record.id, record]));
    setRecords((current) => [
      ...current.map((record) => updated.get(record.id) ?? record),
      ...response.created.map((entry) => entry.record),
    ]);
    setTotal((current) => current + response.created.length);
  }, []);

  const removeRecords = useCallback((ids: string[]) => {
    const removed = new Set(ids);
    setRecords((current) => current.filter((record) => !removed.has(record.id)));
    setTotal((current) => Math.max(0, current - removed.size));
  }, []);

  const createRecord = useCallback(
    async (data: RecordData): Promise<TableRecordDto> => {
      const record = await recordsApi.create(tableId, data);
      if ((typeof query === "string" && query) || typeof query !== "string") await refresh();
      else appendRecord(record);
      return record;
    },
    [appendRecord, query, refresh, tableId],
  );

  return {
    records,
    total,
    loading,
    loadingMore,
    error,
    hasMore: records.length < total,
    loadMore,
    refresh,
    replaceRecord,
    mergeRecord,
    appendRecord,
    applyBatch,
    removeRecords,
    createRecord,
  };
}
