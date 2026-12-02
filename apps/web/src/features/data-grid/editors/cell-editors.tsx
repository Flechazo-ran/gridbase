import { Checkbox, DatePicker, Input, Select } from "antd";
import type { BasicEditableFieldType, FieldDefinition, JsonValue, RelationDisplayState } from "@internal-multitable/shared";
import dayjs from "dayjs";
import { useMemo, useRef, useState, type ComponentType, type KeyboardEvent } from "react";

import { useRelationPickerOptions, type RelationPickerOption } from "./use-relation-picker-options";
import { useEditorPopupContainer } from "./editor-interaction-boundary";

export interface CellEditorProps {
  field: FieldDefinition;
  value: JsonValue | undefined;
  relationDisplay?: RelationDisplayState;
  onCancel(): void;
  onCommit(value: JsonValue): void;
  onMove(direction: -1 | 1): void;
}

type Editor = ComponentType<CellEditorProps>;

function isEscapeKey(key: string): boolean {
  return key === "Escape" || key === "Esc" || key === "ESC";
}

function sameSelection(left: JsonValue | undefined, right: JsonValue): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function useCommitKeys(
  value: JsonValue,
  props: Pick<CellEditorProps, "onCancel" | "onCommit" | "onMove">,
  multiline = false,
) {
  return (event: KeyboardEvent): void => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.key === "Process") return;
    if (isEscapeKey(event.key)) {
      event.preventDefault();
      props.onCancel();
    } else if (event.key === "Tab") {
      event.preventDefault();
      props.onCommit(value);
      props.onMove(event.shiftKey ? -1 : 1);
    } else if (
      event.key === "Enter" &&
      (!multiline || event.metaKey || event.ctrlKey)
    ) {
      event.preventDefault();
      props.onCommit(value);
    }
  };
}

const TextEditor: Editor = (props) => {
  const [value, setValue] = useState(typeof props.value === "string" ? props.value : "");
  const settled = useRef(false);
  const cancel = () => {
    settled.current = true;
    props.onCancel();
  };
  const commit = () => {
    if (settled.current) return;
    settled.current = true;
    props.onCommit(value);
  };
  return (
    <Input
      autoFocus
      aria-label={`编辑${props.field.name}`}
      value={value}
      onBlur={() => window.setTimeout(commit, 100)}
      onChange={(event) => setValue(event.target.value)}
      onKeyDownCapture={useCommitKeys(value, { ...props, onCancel: cancel, onCommit: commit })}
    />
  );
};

const LongTextEditor: Editor = (props) => {
  const [value, setValue] = useState(typeof props.value === "string" ? props.value : "");
  const settled = useRef(false);
  const cancel = () => {
    settled.current = true;
    props.onCancel();
  };
  const commit = () => {
    if (settled.current) return;
    settled.current = true;
    props.onCommit(value);
  };
  return (
    <Input.TextArea
      autoFocus
      aria-label={`编辑${props.field.name}`}
      value={value}
      autoSize={false}
      rows={1}
      className="grid-cell-textarea-editor"
      onBlur={() => window.setTimeout(commit, 100)}
      onChange={(event) => setValue(event.target.value)}
      onKeyDownCapture={useCommitKeys(value, { ...props, onCancel: cancel, onCommit: commit }, true)}
    />
  );
};

const NumberEditor: Editor = (props) => {
  const [rawValue, setRawValue] = useState(typeof props.value === "number" ? String(props.value) : "");
  const [invalid, setInvalid] = useState(false);
  const settled = useRef(false);
  const commit = (): boolean => {
    if (settled.current) return true;
    if (rawValue.trim() === "") {
      settled.current = true;
      props.onCommit(0);
      return true;
    }
    // Keep incomplete values (for example "12500.") untouched while typing.
    if (!/^-?(?:\d+|\d*\.\d+)$/.test(rawValue)) {
      setInvalid(true);
      return false;
    }
    const value = Number(rawValue);
    if (!Number.isFinite(value)) {
      setInvalid(true);
      return false;
    }
    settled.current = true;
    props.onCommit(value);
    return true;
  };
  return (
    <Input
      autoFocus
      aria-label={`编辑${props.field.name}`}
      aria-invalid={invalid || undefined}
      inputMode="decimal"
      value={rawValue}
      onBlur={() => window.setTimeout(() => { void commit(); }, 100)}
      onChange={(event) => {
        setRawValue(event.target.value);
        setInvalid(false);
      }}
      onKeyDownCapture={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.key === "Process") return;
        if (isEscapeKey(event.key)) {
          event.preventDefault();
          settled.current = true;
          props.onCancel();
        } else if (event.key === "Tab") {
          if (!commit()) {
            event.preventDefault();
            return;
          }
          event.preventDefault();
          props.onMove(event.shiftKey ? -1 : 1);
        } else if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
      }}
    />
  );
};

const DateEditor: Editor = (props) => {
  const includeTime = props.field.config.includeTime === true;
  const initial = typeof props.value === "string" ? dayjs(props.value) : null;
  const getPopupContainer = useEditorPopupContainer();
  return (
    <DatePicker
      autoFocus
      open
      aria-label={`编辑${props.field.name}`}
      defaultValue={initial?.isValid() ? initial : null}
      format={includeTime ? "YYYY-MM-DD HH:mm:ss" : String(props.field.config.format ?? "YYYY-MM-DD")}
      showTime={includeTime}
      getPopupContainer={getPopupContainer}
      onChange={(next) =>
        props.onCommit(next ? (includeTime ? next.toISOString() : next.format("YYYY-MM-DD")) : null)
      }
      onKeyDownCapture={(event) => {
        event.stopPropagation();
        if (isEscapeKey(event.key)) {
          event.preventDefault();
          props.onCancel();
        }
      }}
    />
  );
};

const CheckboxEditor: Editor = (props) => (
  <Checkbox
    autoFocus
    aria-label={`编辑${props.field.name}`}
    checked={props.value === true}
    onChange={(event) => props.onCommit(event.target.checked)}
    onKeyDown={(event) => {
      event.stopPropagation();
      if (isEscapeKey(event.key)) props.onCancel();
    }}
  />
);

const SelectEditor: Editor = (props) => {
  const multiple = props.field.fieldType === "multi_select";
  const value = multiple
    ? Array.isArray(props.value)
      ? props.value.filter((item): item is string => typeof item === "string")
      : []
    : typeof props.value === "string"
      ? props.value
      : undefined;
  const getPopupContainer = useEditorPopupContainer();
  const settled = useRef(false);
  const commit = (next: JsonValue) => {
    if (settled.current) return;
    settled.current = true;
    props.onCommit(next);
  };
  const cancel = () => {
    if (settled.current) return;
    settled.current = true;
    props.onCancel();
  };
  return (
    <Select
      autoFocus
      open
      allowClear
      aria-label={`编辑${props.field.name}`}
      mode={multiple ? "multiple" : undefined}
      value={value}
      getPopupContainer={getPopupContainer}
      options={props.field.options
        .filter((option) => !option.isDeleted)
        .map((option) => ({ label: option.label, value: option.id }))}
      onChange={(next) => {
        if (multiple) props.onCommit((next ?? []) as JsonValue);
        else commit((next ?? null) as JsonValue);
      }}
      onSelect={(next) => {
        if (!multiple) {
          if (sameSelection(value as JsonValue | undefined, next as JsonValue)) cancel();
          else commit(next as JsonValue);
        }
      }}
      onInputKeyDown={(event) => {
        event.stopPropagation();
        if (isEscapeKey(event.key)) {
          event.preventDefault();
          cancel();
        }
      }}
    />
  );
};

const RelationEditor: Editor = (props) => {
  const multiple = (props.field.config.multiple as boolean | undefined) === true;
  const value = useMemo(
    () => multiple
      ? (Array.isArray(props.value) ? props.value : [])
      : typeof props.value === "string" ? props.value : undefined,
    [multiple, props.value],
  );
  const selectedOptions = useMemo<RelationPickerOption[]>(
    () => (props.relationDisplay?.values ?? []).map((item) => ({
      label: `${item.isDeleted ? "已删除记录：" : ""}${item.label}`,
      value: item.recordId,
      disabled: item.isDeleted,
    })),
    [props.relationDisplay],
  );
  const { error, loading, onPopupScroll, onSearch, options } = useRelationPickerOptions(
    props.field.id,
    selectedOptions,
  );
  const getPopupContainer = useEditorPopupContainer();
  const settled = useRef(false);
  const commit = (next: JsonValue) => {
    if (settled.current) return;
    settled.current = true;
    props.onCommit(next);
  };
  const cancel = () => {
    if (settled.current) return;
    settled.current = true;
    props.onCancel();
  };
  return (
    <Select
      autoFocus
      open
      showSearch
      filterOption={false}
      loading={loading}
      allowClear
      mode={multiple ? "multiple" : undefined}
      aria-label={`编辑${props.field.name}`}
      value={value}
      getPopupContainer={getPopupContainer}
      options={options}
      notFoundContent={error ? "加载关联记录失败" : "未找到关联记录"}
      placeholder="搜索关联记录..."
      onPopupScroll={onPopupScroll}
      onSearch={onSearch}
      onChange={(next) => {
        if (multiple) props.onCommit((next ?? []) as JsonValue);
        else if (next === null) commit(null);
      }}
      onSelect={(next) => {
        if (!multiple) {
          if (sameSelection(value as JsonValue | undefined, next as JsonValue)) cancel();
          else commit(next as JsonValue);
        }
      }}
      onInputKeyDown={(event) => {
        event.stopPropagation();
        if (isEscapeKey(event.key)) {
          event.preventDefault();
          cancel();
        }
      }}
    />
  );
};

export const cellEditorRegistry: Partial<Record<BasicEditableFieldType, Editor>> = {
  text: TextEditor,
  long_text: LongTextEditor,
  number: NumberEditor,
  currency: NumberEditor,
  date: DateEditor,
  checkbox: CheckboxEditor,
  single_select: SelectEditor,
  multi_select: SelectEditor,
  relation: RelationEditor,
};
