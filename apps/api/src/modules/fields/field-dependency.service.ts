import { Injectable } from "@nestjs/common";

import { extractFieldDependencies, parseFormula } from "@internal-multitable/formula-engine";

import type { Prisma } from "../../generated/prisma/client";
import {
  FieldsRepository,
  type FieldWithDetails,
} from "./fields.repository";

export type FieldDependencyType =
  | "primary_field"
  | "view_filter"
  | "view_sort"
  | "view_group"
  | "formula"
  | "computed_relation"
  | "computed_target";

export interface FieldDependencies {
  types: FieldDependencyType[];
  viewIds: string[];
  formulaFieldIds: string[];
  computedFieldIds: string[];
  sourceTableIds: string[];
  relationFieldIds: string[];
}

@Injectable()
export class FieldDependencyService {
  constructor(private readonly repository: FieldsRepository) {}

  async getDependencies(
    field: FieldWithDetails,
    transaction: Prisma.TransactionClient,
  ): Promise<FieldDependencies> {
    const types: FieldDependencyType[] = [];
    if (field.table.primaryFieldId === field.id) types.push("primary_field");

    const references = await this.repository.listViewDependencies(
      field.id,
      transaction,
    );
    if (references.filters.length > 0) types.push("view_filter");
    if (references.sorts.length > 0) types.push("view_sort");
    if (references.groups.length > 0) types.push("view_group");
    const fields = await this.repository.listActiveFields(field.tableId, transaction);
    const formulaFieldIds = fields
      .filter((candidate) => candidate.fieldType === "formula" && candidate.id !== field.id)
      .filter((candidate) => {
        if (typeof candidate.config !== "object" || candidate.config === null || Array.isArray(candidate.config)) return false;
        const expression = (candidate.config as Record<string, unknown>).expression;
        if (typeof expression !== "string") return false;
        try {
          return extractFieldDependencies(parseFormula(expression)).includes(field.id);
        } catch {
          return false;
        }
      })
      .map((candidate) => candidate.id);
    if (formulaFieldIds.length > 0) types.push("formula");
    const computedFields = (await this.repository.listActiveComputedFields(transaction))
      .filter((candidate) => candidate.id !== field.id)
      .flatMap((candidate) => {
        if (typeof candidate.config !== "object" || candidate.config === null || Array.isArray(candidate.config)) return [];
        const config = candidate.config as Record<string, unknown>;
        const referencesRelation = config.relationFieldId === field.id;
        const referencesTarget = config.targetFieldId === field.id;
        return referencesRelation || referencesTarget
          ? [{ candidate, referencesRelation, referencesTarget, relationFieldId: config.relationFieldId }]
          : [];
      });
    if (computedFields.some((entry) => entry.referencesRelation)) types.push("computed_relation");
    if (computedFields.some((entry) => entry.referencesTarget)) types.push("computed_target");
    return {
      types,
      viewIds: [...new Set([
        ...references.filters.map((reference) => reference.viewId),
        ...references.sorts.map((reference) => reference.viewId),
        ...references.groups.map((reference) => reference.viewId),
      ])],
      formulaFieldIds,
      computedFieldIds: computedFields.map((entry) => entry.candidate.id),
      sourceTableIds: [...new Set(computedFields.map((entry) => entry.candidate.tableId))],
      relationFieldIds: [...new Set(computedFields.flatMap((entry) =>
        typeof entry.relationFieldId === "string" ? [entry.relationFieldId] : [],
      ))],
    };
  }
}
