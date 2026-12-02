"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useAuth } from "../../../auth/auth-context";
import { AuthLoading } from "../../../components/auth-loading";
import { ApiClientError, tablesApi, type ManagedTable } from "../../../services/api-client";
import { TableWorkspace } from "../../../features/data-grid/components/table-workspace";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface TableResolution {
  requestedSlug: string;
  table: ManagedTable | null;
}

export default function TablePage() {
  const params = useParams<{ slug: string }>();
  const router = useRouter();
  const { loading: authLoading, user } = useAuth();
  const [resolution, setResolution] = useState<TableResolution | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.replace("/login");
      return;
    }
    const requested = params.slug;
    const controller = new AbortController();
    void tablesApi.getBySlug(requested, controller.signal)
      .catch((error: unknown) => {
        if (!(error instanceof ApiClientError) || error.status !== 404 || !UUID_PATTERN.test(requested)) throw error;
        return tablesApi.get(requested);
      })
      .then((nextTable) => {
        if (controller.signal.aborted) return;
        const query = window.location.search;
        const canonicalPath = `/tables/${nextTable.slug}${query}`;
        if (requested !== nextTable.slug) router.replace(canonicalPath);
        setResolution({ requestedSlug: requested, table: nextTable });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResolution({ requestedSlug: requested, table: null });
      });
    return () => controller.abort();
  }, [authLoading, params.slug, router, user]);

  const currentResolution = resolution?.requestedSlug === params.slug ? resolution : null;
  if (authLoading || !user || !currentResolution) return <AuthLoading />;
  return <TableWorkspace tableId={currentResolution.table?.id ?? params.slug} tableSlug={currentResolution.table?.slug ?? params.slug} />;
}
