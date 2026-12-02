import { act, renderHook, waitFor } from "@testing-library/react";
import type { RecordListResponse, RecordQueryRequest, TableRecordDto } from "@internal-multitable/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useTableRecords } from "./use-table-records";

const api = vi.hoisted(() => ({ list: vi.fn(), query: vi.fn() }));

vi.mock("../../../services/api-client", () => ({
  recordsApi: {
    list: api.list,
    query: api.query,
    create: vi.fn(),
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

function record(id: string): TableRecordDto {
  return {
    id,
    tableId: id.startsWith("a") ? "table-a" : "table-b",
    data: { name: id },
    version: 1,
    createdBy: null,
    updatedBy: null,
    createdAt: "2026-08-08T00:00:00.000Z",
    updatedAt: "2026-08-08T00:00:00.000Z",
  };
}

function response(items: TableRecordDto[], total = items.length): RecordListResponse {
  return { items, total, limit: 200, offset: 0 };
}

describe("useTableRecords", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does not request records until its table access is enabled", async () => {
    const { result, rerender } = renderHook(
      ({ enabled }) => useTableRecords("table-a", "", enabled),
      { initialProps: { enabled: false } },
    );
    expect(result.current.loading).toBe(false);
    expect(api.list).not.toHaveBeenCalled();

    api.list.mockResolvedValue(response([record("a-1")]));
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.records).toHaveLength(1));
  });

  it("does not let a stale table response replace the active table", async () => {
    const tableA = deferred<RecordListResponse>();
    const tableB = deferred<RecordListResponse>();
    api.list.mockImplementation((tableId: string) =>
      tableId === "table-a" ? tableA.promise : tableB.promise,
    );

    const { result, rerender } = renderHook(
      ({ tableId }) => useTableRecords(tableId, ""),
      { initialProps: { tableId: "table-a" } },
    );
    rerender({ tableId: "table-b" });

    await act(async () => tableB.resolve(response([record("b-1")])));
    await waitFor(() => expect(result.current.records.map(({ id }) => id)).toEqual(["b-1"]));

    await act(async () => tableA.resolve(response([record("a-1")])));
    expect(result.current.records.map(({ id }) => id)).toEqual(["b-1"]);
  });

  it("does not let an old search response replace newer search results", async () => {
    const first = deferred<RecordListResponse>();
    const second = deferred<RecordListResponse>();
    api.list.mockImplementation(
      (_tableId: string, query: { search: string }) =>
        query.search === "old" ? first.promise : second.promise,
    );

    const { result, rerender } = renderHook(
      ({ search }) => useTableRecords("table-a", search),
      { initialProps: { search: "old" } },
    );
    rerender({ search: "new" });

    await act(async () => second.resolve(response([record("b-new")])));
    await waitFor(() => expect(result.current.records[0]?.id).toBe("b-new"));

    await act(async () => first.resolve(response([record("a-old")])));
    expect(result.current.records[0]?.id).toBe("b-new");
  });

  it("does not let an old View query response replace a newer definition", async () => {
    const first = deferred<RecordListResponse>();
    const second = deferred<RecordListResponse>();
    api.query.mockImplementation(
      (_tableId: string, query: RecordQueryRequest) =>
        query.search === "old-view" ? first.promise : second.promise,
    );

    const { result, rerender } = renderHook(
      ({ query }) => useTableRecords("table-a", query),
      { initialProps: { query: { search: "old-view" } as RecordQueryRequest } },
    );
    rerender({ query: { search: "new-view" } });

    await act(async () => second.resolve(response([record("b-new-view")])));
    await waitFor(() => expect(result.current.records[0]?.id).toBe("b-new-view"));

    await act(async () => first.resolve(response([record("a-old-view")])));
    expect(result.current.records[0]?.id).toBe("b-new-view");
  });

  it("loads later pages without replacing the first page", async () => {
    api.list
      .mockResolvedValueOnce(response([record("a-1")], 2))
      .mockResolvedValueOnce({ ...response([record("a-2")], 2), offset: 1 });
    const { result } = renderHook(() => useTableRecords("table-a", ""));
    await waitFor(() => expect(result.current.records).toHaveLength(1));

    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.records.map(({ id }) => id)).toEqual(["a-1", "a-2"]));
    expect(api.list).toHaveBeenLastCalledWith(
      "table-a",
      expect.objectContaining({ offset: 1 }),
      expect.any(AbortSignal),
    );
  });

  it("keeps enhanced rows visible while a mutation refresh resolves", async () => {
    const refreshResponse = deferred<RecordListResponse>();
    api.list
      .mockResolvedValueOnce(response([{
        ...record("a-1"),
        data: { name: "A", participantStatus: "已签合同且已参编" },
      }]))
      .mockReturnValueOnce(refreshResponse.promise);
    const { result } = renderHook(() => useTableRecords("table-a", ""));
    await waitFor(() => expect(result.current.records).toHaveLength(1));

    act(() => { void result.current.refresh(); });
    expect(result.current.records[0]?.data.participantStatus).toBe("已签合同且已参编");

    await act(async () => refreshResponse.resolve(response([{
      ...record("a-1"),
      version: 2,
      data: { name: "B", participantStatus: "已签合同且已参编" },
    }])));
    expect(result.current.records[0]).toMatchObject({ version: 2, data: { name: "B", participantStatus: "已签合同且已参编" } });
  });

  it("merges narrow mutation responses without dropping list-only projections", async () => {
    api.list.mockResolvedValue(response([{
      ...record("a-1"),
      data: { name: "A", participantStatus: "已签合同且已参编", sourceContracts: ["contract-1"] },
    }]));
    const { result } = renderHook(() => useTableRecords("table-a", ""));
    await waitFor(() => expect(result.current.records).toHaveLength(1));

    act(() => result.current.mergeRecord({
      ...record("a-1"),
      version: 2,
      data: { name: "B" },
    }));

    expect(result.current.records[0]).toMatchObject({
      version: 2,
      data: { name: "B", participantStatus: "已签合同且已参编", sourceContracts: ["contract-1"] },
    });
  });

  it("removes an explicitly cleared field without dropping list-only projections", async () => {
    api.list.mockResolvedValue(response([{
      ...record("a-1"),
      data: { notes: "before", participantStatus: "已签合同且已参编", sourceContracts: ["contract-1"] },
    }]));
    const { result } = renderHook(() => useTableRecords("table-a", ""));
    await waitFor(() => expect(result.current.records).toHaveLength(1));

    act(() => result.current.mergeRecord({
      ...record("a-1"),
      version: 2,
      data: {},
    }, { clearedFieldIds: ["notes"] }));

    expect(result.current.records[0]).toMatchObject({
      version: 2,
      data: { participantStatus: "已签合同且已参编", sourceContracts: ["contract-1"] },
    });
    expect(result.current.records[0]?.data).not.toHaveProperty("notes");
  });

  it("does not let a narrow mutation null out a derived projection", async () => {
    api.list.mockResolvedValue(response([{
      ...record("a-1"),
      data: { name: "A", participantStatus: "已签合同且已参编" },
    }]));
    const { result } = renderHook(() => useTableRecords("table-a", ""));
    await waitFor(() => expect(result.current.records).toHaveLength(1));

    act(() => result.current.mergeRecord({
      ...record("a-1"),
      version: 2,
      data: { name: "B", participantStatus: null },
    }));

    expect(result.current.records[0]).toMatchObject({
      version: 2,
      data: { name: "B", participantStatus: "已签合同且已参编" },
    });
  });
});
