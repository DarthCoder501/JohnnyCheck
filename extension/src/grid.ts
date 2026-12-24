import {
  type RatingRequestItem,
  type RatingsResponse,
} from "../../shared/src/contract";
import { courseCacheKey, localCacheKey } from "../../shared/src/keys";
import {
  instructorTextsFromCell,
  parseInstructor,
  type InstructorCellNode,
} from "../../shared/src/names";
import { cleanText } from "../../shared/src/normalize";
import { isPlaceholder } from "../../shared/src/placeholders";
import {
  canPaintInstructor,
  instructorChip,
  paintInstructorCell,
  plainInstructorCell,
  type ChipPaint,
} from "./chip";
import {
  paintReply,
  paintSlots,
  type LocalRatings,
  type Paintable,
} from "./paint";
import {
  createRecentController,
  type CourseSlotInfo,
  type DeliverCourse,
  type DeliverRatings,
  type RecentController,
} from "./recent-professors";

/** Content script to service worker. The service worker answers with `RatingsQueryReply`. */
export interface RatingsQueryMessage {
  items: RatingRequestItem[];
}

export type RatingsQueryReply = RatingsResponse;

export interface ViewHost {
  requestAnimationFrame(callback: () => void): number;
  MutationObserver: typeof MutationObserver;
}

/** Browse `table.grid` no longer sets role="grid". Registration uses `table.search-results-table`. */
const GRID_SELECTOR = "table.grid, table.search-results-table";

function headerLabel(header: Element): string {
  return (header.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function columnCell(
  row: Element,
  headers: readonly Element[],
  property: string,
  label: string,
  keyed: boolean,
): Element | null {
  if (keyed)
    return row.querySelector(`:scope > td[data-property="${property}"]`);
  const index = headers.findIndex((header) => headerLabel(header) === label);
  if (index < 0) return null;
  return row.querySelectorAll(":scope > td")[index] ?? null;
}

function columnCellAny(
  row: Element,
  headers: readonly Element[],
  properties: readonly string[],
  labels: readonly string[],
  keyed: boolean,
): Element | null {
  if (keyed) {
    for (const property of properties) {
      const found = row.querySelector(
        `:scope > td[data-property="${property}"]`,
      );
      if (found !== null) return found;
    }
    return null;
  }
  const index = headers.findIndex((header) =>
    labels.includes(headerLabel(header)),
  );
  if (index < 0) return null;
  return row.querySelectorAll(":scope > td")[index] ?? null;
}

function columnText(cell: Element | null): string | null {
  if (cell === null) return null;
  const text = cell.textContent ?? "";
  return text.trim() === "" ? null : text;
}

/**
 * Extracts `(subject, courseNumber)` for an unassigned row.
 * Handles both separate Subject + Course Number columns and combined cells like `CUS 1115`.
 */
function resolveCourseParts(
  rawSubject: string | null,
  rawCourseNumber: string | null,
): { subject: string; courseNumber: string } | null {
  const subjectText = rawSubject !== null ? cleanText(rawSubject) : "";
  const courseText = rawCourseNumber !== null ? cleanText(rawCourseNumber) : "";
  if (courseText === "") return null;

  const combined = /^([A-Za-z]{2,6})\s+([0-9][A-Za-z0-9-]*)$/.exec(courseText);
  if (combined !== null) {
    const code = combined[1] ?? "";
    const num = combined[2] ?? "";
    if (num === "") return null;
    return {
      subject: subjectText !== "" ? subjectText : code,
      courseNumber: num,
    };
  }

  if (subjectText === "") return null;
  return { subject: subjectText, courseNumber: courseText };
}

interface UnassignedSlot {
  cell: HTMLElement;
  course: CourseSlotInfo;
}

interface CollectedGrid {
  slots: Paintable[];
  unassigned: UnassignedSlot[];
}

function dataRows(table: Element): Element[] {
  const marked = [...table.querySelectorAll(':scope > tbody > tr[role="row"]')];
  if (marked.length > 0) return marked;
  return [...table.querySelectorAll(":scope > tbody > tr")];
}

function instructorNames(cell: HTMLElement): string[] {
  if (cell.querySelector("a.instructor-contact-link") !== null) {
    return instructorTextsFromCell(cell as unknown as InstructorCellNode);
  }
  const copy = cell.cloneNode(true) as HTMLElement;
  for (const chip of copy.querySelectorAll(".rspr-chip")) chip.remove();
  return instructorTextsFromCell(copy as unknown as InstructorCellNode);
}

function resultTables(root: ParentNode): Element[] {
  const tables = [...root.querySelectorAll(GRID_SELECTOR)];
  if (isGrid(root)) tables.unshift(root);
  return tables;
}

function isGrid(root: ParentNode): root is Element {
  return (
    typeof (root as Element).matches === "function" &&
    (root as Element).matches(GRID_SELECTOR)
  );
}

interface Layout {
  headers: Element[];
  keyed: boolean;
}

function indexRows(root: ParentNode): Map<Element, Layout> {
  const index = new Map<Element, Layout>();
  for (const table of resultTables(root)) {
    const headers = [...table.querySelectorAll(":scope > thead > tr > th")];
    const keyed = table.querySelector("[data-property]") !== null;
    const instructorHeader = keyed
      ? headers.some(
          (header) => header.getAttribute("data-property") === "instructor",
        )
      : headers.some((header) => headerLabel(header) === "instructor");
    if (!instructorHeader) continue;
    const layout = { headers, keyed };
    for (const row of dataRows(table)) index.set(row, layout);
  }
  return index;
}

function collectGrid(
  index: ReadonlyMap<Element, Layout>,
  cacheVersion: number,
  rows: Iterable<Element> = index.keys(),
): CollectedGrid {
  const slots: Paintable[] = [];
  const unassigned: UnassignedSlot[] = [];
  for (const row of rows) {
    const layout = index.get(row);
    if (!layout) continue;
    const { headers, keyed } = layout;
    const instructor = columnCell(
      row,
      headers,
      "instructor",
      "instructor",
      keyed,
    );
    if (instructor === null) continue;
    const cell = instructor as HTMLElement;
    const names = instructorNames(cell);
    const campus = columnText(
      columnCell(row, headers, "campus", "campus", keyed),
    );
    const subjectCell =
      columnCell(
        row,
        headers,
        "subjectDescription",
        "subject description",
        keyed,
      ) ??
      (keyed ? null : columnCell(row, headers, "subject", "subject", false));
    const subject = columnText(subjectCell);
    let rowAdded = 0;
    for (let index = 0; index < names.length; index += 1) {
      const name = names[index];
      const linked = canPaintInstructor(cell, index);
      if (name === undefined || (!linked && !plainInstructorCell(cell)))
        continue;
      const parsed = parseInstructor(name);
      if (parsed === null) continue;
      rowAdded += 1;
      // Remove any prior recent-professors trigger if Banner filled in a real instructor
      cell.querySelector(":scope > .rspr-recent-chip")?.remove();
      const key = localCacheKey(cacheVersion, campus, subject, parsed);
      const item: RatingRequestItem = { key, name, campus, subject };
      slots.push({
        key,
        item,
        cell,
        hasChip: () => instructorChip(cell, index) !== null,
        show(paint: ChipPaint, refresh?: boolean) {
          const paints: ChipPaint[] = [];
          paints[index] = paint;
          paintInstructorCell(cell, paints, refresh === true);
        },
      });
    }
    if (
      rowAdded === 0 &&
      (names.length === 0 || names.every((n) => isPlaceholder(n)))
    ) {
      const rawCourseNumber = columnText(
        columnCellAny(
          row,
          headers,
          ["courseNumber"],
          ["course number", "course"],
          keyed,
        ),
      );
      const titleCell = columnCellAny(
        row,
        headers,
        ["courseTitle"],
        ["title", "course title"],
        keyed,
      );
      // Registration appends the course code and CRN after the title link.
      const rawCourseTitle = columnText(
        titleCell?.querySelector(".section-details-link") ?? titleCell,
      );
      const parts = resolveCourseParts(subject, rawCourseNumber);
      if (parts !== null) {
        unassigned.push({
          cell,
          course: {
            cacheKey: courseCacheKey(
              cacheVersion,
              parts.subject,
              parts.courseNumber,
            ),
            subject: parts.subject,
            courseNumber: parts.courseNumber,
            courseTitle:
              rawCourseTitle !== null ? cleanText(rawCourseTitle) : null,
            campus,
          },
        });
      }
    }
  }
  return { slots, unassigned };
}

/** Loading diamonds for real names, plus the request the service worker will answer. No fetch. */
export function scanGrid(
  root: ParentNode,
  cacheVersion: number,
): RatingsQueryMessage {
  const items: RatingRequestItem[] = [];
  const seen = new Set<string>();
  for (const slot of collectGrid(indexRows(root), cacheVersion).slots) {
    slot.show("loading");
    if (seen.has(slot.key)) continue;
    seen.add(slot.key);
    items.push(slot.item);
  }
  return { items };
}

/** One frame per burst. Banner replaces the results subtree and fills instructor HTML after the cells. */
export function observeGrid(
  parent: Element,
  cacheVersion: number,
  view: ViewHost,
  local?: LocalRatings,
  deliver?: (message: RatingsQueryMessage) => void,
  wake?: () => void,
  deliverCourse?: DeliverCourse,
  deliverRatings?: DeliverRatings,
): { disconnect(): void; applyReply(reply: RatingsQueryReply): void } {
  let frame: number | null = null;
  let stopped = false;
  let pass = 0;
  let reading = false;
  let fullScan = true;
  const dirty = new Set<Element>();
  let index = new Map<Element, Layout>();
  const memory = new Map<string, unknown>();
  const pending = new Map<string, Paintable[]>();
  const deferred: RatingsQueryReply[] = [];
  const applyReply = (reply: RatingsQueryReply) => {
    if (stopped || reply.cacheVersion !== cacheVersion) return;
    // A reply can arrive while the replacement cells are waiting for storage.
    if (reading) {
      deferred.push(reply);
      return;
    }
    paintReply(reply, cacheVersion, pending, local, Date.now(), memory);
    for (const key of Object.keys(reply.results)) pending.delete(key);
  };
  const recent: RecentController | null =
    parent.ownerDocument !== null
      ? createRecentController(
          parent.ownerDocument,
          local,
          deliverCourse,
          deliverRatings,
        )
      : null;
  const scan = () => {
    frame = null;
    if (stopped) return;
    const mine = ++pass;
    // A superseded storage read never painted its rows. Include them again.
    const changed = fullScan || reading ? undefined : new Set(dirty);
    dirty.clear();
    fullScan = false;
    reading = true;
    if (!changed) index = indexRows(parent);
    const { slots, unassigned } = collectGrid(index, cacheVersion, changed);
    if (!changed) pending.clear();
    else {
      for (const [key, waiting] of pending) {
        const keep = waiting.filter(({ cell }) => {
          const row = cell.closest("tr");
          return row !== null && !changed.has(row);
        });
        if (keep.length) pending.set(key, keep);
        else pending.delete(key);
      }
    }
    if (recent !== null) {
      for (const entry of unassigned) {
        recent.mountTrigger(entry.cell, entry.course);
      }
      recent.reconcile();
    }
    void paintSlots(
      slots,
      local,
      deliver &&
        (({ items }) => {
          // An outstanding request may have completed during the storage read.
          const needed = items.filter(
            (item) =>
              !deferred.some((reply) => Object.hasOwn(reply.results, item.key)),
          );
          if (needed.length) deliver({ items: needed });
        }),
      () => stopped || mine !== pass,
      wake,
      memory,
    ).then((next) => {
      if (stopped || mine !== pass) return;
      reading = false;
      for (const [key, waiting] of next) {
        const existing = pending.get(key);
        if (existing) existing.push(...waiting);
        else pending.set(key, waiting);
      }
      for (const reply of deferred.splice(0)) applyReply(reply);
    });
  };
  const schedule = () => {
    if (stopped || frame !== null) return;
    frame = view.requestAnimationFrame(scan);
  };
  const invalidate = (target: Node) => {
    const element =
      target.nodeType === 1 ? (target as Element) : target.parentElement;
    const row = element?.closest("tbody > tr");
    if (row && index.has(row)) dirty.add(row);
    else fullScan = true;
    schedule();
  };
  // Our own inserts and replacements would otherwise trigger a full table
  // scan and another storage read for each partial reply. Keep removals visible.
  const observer = new view.MutationObserver((records) => {
    const inserted = new Set<Node>();
    const removed = new Set<Node>();
    for (const record of records) {
      if (
        record.type === "attributes" &&
        record.attributeName === "class" &&
        (record.target as Element).matches("td.rspr-cell, .rspr-chip")
      )
        continue;
      if (
        record.type !== "childList" ||
        ![...record.addedNodes, ...record.removedNodes].every(
          (node) =>
            node.nodeType === 1 && (node as Element).matches(".rspr-chip"),
        )
      ) {
        // Row eligibility and column mapping can change across the table.
        if (
          record.attributeName === "role" ||
          record.attributeName === "data-property"
        )
          fullScan = true;
        invalidate(record.target);
        continue;
      }
      // Some DOMs split a replacement into separate insert and remove records.
      if (record.addedNodes.length) inserted.add(record.target);
      if (record.removedNodes.length) removed.add(record.target);
    }
    for (const target of removed) {
      if (!inserted.has(target)) invalidate(target);
    }
  });
  observer.observe(parent, {
    attributeFilter: ["class", "role", "data-property"],
    childList: true,
    characterData: true,
    subtree: true,
  });
  schedule();
  return {
    disconnect() {
      stopped = true;
      observer.disconnect();
      recent?.close();
    },
    applyReply,
  };
}
