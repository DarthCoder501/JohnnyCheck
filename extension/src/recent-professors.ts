import {
  isFreshStoredCourseProfessors,
  rmpProfileUrl,
  toStoredCourseProfessors,
  toStoredRating,
  unavailableCourseProfessors,
  unavailableResult,
  type CourseProfessorsRequest,
  type CourseProfessorsResponse,
  type RatingRequestItem,
  type RatingResult,
  type RatingsResponse,
  type RecentProfessor,
} from "../../shared/src/contract";
import { cleanText } from "../../shared/src/normalize";
import { storedResult, type LocalRatings } from "./paint";

export interface CourseSlotInfo {
  cacheKey: string;
  subject: string;
  courseNumber: string;
  courseTitle: string | null;
  campus: string | null;
}

export type DeliverCourse = (
  request: CourseProfessorsRequest,
) => Promise<CourseProfessorsResponse>;

export type DeliverRatings = (message: {
  items: RatingRequestItem[];
}) => Promise<RatingsResponse | null>;

export interface RecentController {
  mountTrigger(cell: HTMLElement, course: CourseSlotInfo): HTMLElement;
  reconcile(): void;
  close(): void;
}

const UPPERCASE_WORDS = new Set([
  "I",
  "II",
  "III",
  "IV",
  "V",
  "VI",
  "AI",
  "IT",
  "US",
  "UK",
  "NYC",
  "SQL",
  "HTML",
  "CSS",
  "API",
  "MBA",
  "CPA",
  "GIS",
  "DNA",
  "RNA",
  "LAB",
  "CCPS",
  "SJC",
  "TCB",
  "CPS",
  "PHARMD",
]);

const MINOR_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

/** Turns Banner's shouting ALL-CAPS titles (`SOFTWARE APPLICATION`) into readable title case. */
export function formatDisplayText(raw: string): string {
  const text = cleanText(raw);
  if (text === "") return "";
  const letters = text.replace(/[^A-Za-z]/g, "");
  if (letters !== "" && letters !== letters.toUpperCase()) {
    return text;
  }
  const words = text.split(" ");
  return words
    .map((word, index) => {
      if (word === "&" || word === "-" || word === "–" || word === "/") {
        return word;
      }
      const bare = word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
      if (UPPERCASE_WORDS.has(bare.toUpperCase())) {
        return word.toUpperCase();
      }
      const lower = word.toLowerCase();
      if (index > 0 && MINOR_WORDS.has(lower)) {
        return lower;
      }
      return lower.replace(/(^|[-(/])([a-z])/g, (_, sep: string, ch: string) => {
        return `${sep}${ch.toUpperCase()}`;
      });
    })
    .join(" ");
}

function scoreBand(quality: number): "high" | "mid" | "low" {
  const shown = Number(quality.toFixed(1));
  if (shown >= 4) return "high";
  if (shown >= 3) return "mid";
  return "low";
}

function reviewCount(count: number): string {
  return `${count} ${count === 1 ? "Review" : "Reviews"}`;
}

function formatTermsSummary(terms: readonly string[]): string {
  if (terms.length === 0) return "";
  if (terms.length <= 2) return terms.join(" · ");
  return `${terms.slice(0, 2).join(" · ")} +${terms.length - 2} more`;
}

function courseHeadingText(
  course: CourseSlotInfo,
  subjectCode: string | null,
  bannerTitle: string | null,
): { codeLine: string; titleLine: string | null } {
  const codeLine = subjectCode
    ? `${subjectCode} ${course.courseNumber}`
    : `${formatDisplayText(course.subject)} ${course.courseNumber}`;
  const rawTitle = course.courseTitle ?? bannerTitle;
  const titleLine = rawTitle ? formatDisplayText(rawTitle) : null;
  return { codeLine, titleLine };
}

function stopGridEvent(event: Event): void {
  if (event.type === "keydown") {
    if (
      "key" in event &&
      (event.key === "Enter" || event.key === " " || event.key === "Escape")
    ) {
      event.stopPropagation();
    }
    return;
  }
  event.stopPropagation();
}

function renderRatingSlot(
  doc: Document,
  container: HTMLElement,
  person: string,
  rating: RatingResult | "loading",
): void {
  container.textContent = "";
  container.className = "rspr-recent-rating";

  if (rating === "loading") {
    const shimmer = doc.createElement("span");
    shimmer.className = "rspr-recent-rating-loading";
    shimmer.textContent = "Loading…";
    container.append(shimmer);
    return;
  }

  if (rating.status === "rated") {
    container.classList.add(`rspr-${scoreBand(rating.quality)}`);
    const topLine = doc.createElement("span");
    topLine.className = "rspr-recent-score-line";

    const grade = doc.createElement("span");
    grade.className = "rspr-grade";
    grade.textContent = `${rating.quality.toFixed(1)}/5`;

    const sep = doc.createElement("span");
    sep.className = "rspr-sep";
    sep.textContent = " · ";

    const link = doc.createElement("a");
    link.className = "rspr-score";
    const meta = doc.createElement("span");
    meta.className = "rspr-meta";
    meta.textContent = reviewCount(rating.numRatings);
    const arrow = doc.createElement("span");
    arrow.className = "rspr-out";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "↗";
    link.append(meta, arrow);
    const label = `${person}, Rate My Professors, ${rating.quality.toFixed(1)} out of 5, ${rating.match === "possible" ? "possible match" : `${rating.numRatings} ratings`}`;
    link.setAttribute("aria-label", label);
    link.setAttribute("title", label);
    link.setAttribute("href", rmpProfileUrl(rating.legacyId));
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");

    topLine.append(grade, sep, link);
    container.append(topLine);

    if (rating.match === "possible") {
      const note = doc.createElement("span");
      note.className = "rspr-note";
      note.textContent = "Possible Match";
      container.append(note);
    }
    return;
  }

  if (rating.status === "unrated") {
    const link = doc.createElement("a");
    link.className = "rspr-score";
    const meta = doc.createElement("span");
    meta.className = "rspr-meta";
    meta.textContent = "No Ratings Yet";
    const arrow = doc.createElement("span");
    arrow.className = "rspr-out";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "↗";
    link.append(meta, arrow);
    const label = `${person}, Rate My Professors, no ratings yet`;
    link.setAttribute("aria-label", label);
    link.setAttribute("title", label);
    link.setAttribute("href", rmpProfileUrl(rating.legacyId));
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    container.append(link);
    return;
  }

  const plain = doc.createElement("span");
  plain.className = "rspr-plain";
  plain.textContent =
    rating.status === "not_listed" ? "Not Listed" : "Unavailable";
  container.append(plain);
}

export function createRecentController(
  doc: Document,
  local?: LocalRatings,
  deliverCourse?: DeliverCourse,
  deliverRatings?: DeliverRatings,
): RecentController {
  let openPanel: HTMLElement | null = null;
  let openTrigger: HTMLButtonElement | null = null;
  let openToken = 0;

  const win = doc.defaultView;

  const positionPanel = () => {
    if (openPanel === null || openTrigger === null) return;
    if (!openTrigger.isConnected) {
      close();
      return;
    }
    const rect = openTrigger.getBoundingClientRect();
    const viewW = win?.innerWidth ?? 1280;
    const viewH = win?.innerHeight ?? 800;
    if (
      rect.width === 0 &&
      rect.height === 0 &&
      rect.top === 0 &&
      rect.left === 0
    ) {
      // Synthetic DOM environment (e.g. happy-dom) where layout boxes are 0
      openPanel.style.top = "8px";
      openPanel.style.left = "8px";
      return;
    }
    if (rect.bottom < 0 || rect.top > viewH) {
      close();
      return;
    }
    const pad = 12;
    const gap = 6;
    const panelWidth = Math.min(372, Math.max(240, viewW - pad * 2));
    openPanel.style.width = `${panelWidth}px`;

    const left = Math.max(
      pad,
      Math.min(rect.left, viewW - panelWidth - pad),
    );
    openPanel.style.left = `${Math.round(left)}px`;

    const spaceBelow = viewH - rect.bottom - gap - pad;
    const spaceAbove = rect.top - gap - pad;
    const panelHeight = openPanel.offsetHeight || 260;

    if (spaceBelow >= Math.min(panelHeight, 240) || spaceBelow >= spaceAbove) {
      openPanel.style.top = `${Math.round(rect.bottom + gap)}px`;
      openPanel.style.bottom = "";
      openPanel.style.maxHeight = `${Math.max(160, Math.min(340, Math.floor(spaceBelow)))}px`;
    } else {
      openPanel.style.top = "";
      openPanel.style.bottom = `${Math.round(viewH - rect.top + gap)}px`;
      openPanel.style.maxHeight = `${Math.max(160, Math.min(340, Math.floor(spaceAbove)))}px`;
    }
  };

  const onDocumentMouseDown = (event: Event) => {
    if (openPanel === null) return;
    const target = event.target as Node | null;
    if (target !== null) {
      if (openPanel.contains(target)) return;
      if (openTrigger !== null && openTrigger.contains(target)) return;
    }
    close();
  };

  const onDocumentKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || openPanel === null) return;
    event.preventDefault();
    event.stopPropagation();
    const triggerToFocus = openTrigger;
    close();
    triggerToFocus?.focus();
  };

  const onViewportChange = () => {
    positionPanel();
  };

  const detachGlobalListeners = () => {
    doc.removeEventListener("mousedown", onDocumentMouseDown, true);
    doc.removeEventListener("keydown", onDocumentKeyDown, true);
    win?.removeEventListener("scroll", onViewportChange, true);
    win?.removeEventListener("resize", onViewportChange);
  };

  const attachGlobalListeners = () => {
    doc.addEventListener("mousedown", onDocumentMouseDown, true);
    doc.addEventListener("keydown", onDocumentKeyDown, true);
    win?.addEventListener("scroll", onViewportChange, true);
    win?.addEventListener("resize", onViewportChange);
  };

  const close = () => {
    openToken += 1;
    detachGlobalListeners();
    if (openTrigger !== null) {
      openTrigger.setAttribute("aria-expanded", "false");
      openTrigger.removeAttribute("aria-controls");
      openTrigger.classList.remove("rspr-open");
    }
    openPanel?.remove();
    openPanel = null;
    openTrigger = null;
  };

  const renderSkeleton = (body: HTMLElement) => {
    body.textContent = "";
    const wrap = doc.createElement("div");
    wrap.className = "rspr-recent-loading";
    wrap.setAttribute("role", "status");
    wrap.setAttribute("aria-busy", "true");
    wrap.setAttribute("aria-label", "Loading recent professors");

    for (let i = 0; i < 3; i += 1) {
      const skel = doc.createElement("div");
      skel.className = "rspr-recent-skeleton-row";
      const left = doc.createElement("div");
      left.className = "rspr-recent-skeleton-left";
      const bar1 = doc.createElement("span");
      bar1.className = "rspr-recent-skeleton-bar rspr-skel-name";
      const bar2 = doc.createElement("span");
      bar2.className = "rspr-recent-skeleton-bar rspr-skel-term";
      left.append(bar1, bar2);
      const right = doc.createElement("span");
      right.className = "rspr-recent-skeleton-bar rspr-skel-score";
      skel.append(left, right);
      wrap.append(skel);
    }

    const caption = doc.createElement("p");
    caption.className = "rspr-recent-loading-text";
    caption.textContent = "Looking up recent professors…";
    wrap.append(caption);
    body.append(wrap);
  };

  const renderError = (
    body: HTMLElement,
    onRetry: () => void,
  ) => {
    body.textContent = "";
    const box = doc.createElement("div");
    box.className = "rspr-recent-state";
    box.setAttribute("role", "status");

    const heading = doc.createElement("p");
    heading.className = "rspr-recent-state-title";
    heading.textContent = "Couldn't load recent professors";

    const detail = doc.createElement("p");
    detail.className = "rspr-recent-state-detail";
    detail.textContent = "Banner or the ratings server did not respond. Try again in a moment.";

    const retry = doc.createElement("button");
    retry.type = "button";
    retry.className = "rspr-recent-retry";
    retry.textContent = "Try again";
    retry.addEventListener("click", (e) => {
      e.stopPropagation();
      onRetry();
    });

    box.append(heading, detail, retry);
    body.append(box);
  };

  const renderEmpty = (body: HTMLElement, termsCount: number) => {
    body.textContent = "";
    const box = doc.createElement("div");
    box.className = "rspr-recent-state";
    box.setAttribute("role", "status");

    const heading = doc.createElement("p");
    heading.className = "rspr-recent-state-title";
    heading.textContent = "No recent professors found";

    const detail = doc.createElement("p");
    detail.className = "rspr-recent-state-detail";
    detail.textContent =
      termsCount > 0
        ? `No instructors were listed for this course in the last ${termsCount} terms.`
        : "No recent St. John's listings were found for this course.";

    box.append(heading, detail);
    body.append(box);
  };

  const renderProfessors = async (
    token: number,
    course: CourseSlotInfo,
    response: CourseProfessorsResponse,
    titleEl: HTMLElement,
    subtitleEl: HTMLElement,
    body: HTMLElement,
    footer: HTMLElement,
  ) => {
    if (token !== openToken) return;

    const { codeLine, titleLine } = courseHeadingText(
      course,
      response.subjectCode,
      response.courseTitle,
    );
    titleEl.textContent = titleLine ? `${codeLine} · ${titleLine}` : codeLine;
    const termCount = response.termsSearched.length;
    subtitleEl.textContent =
      termCount > 0
        ? `Recent Professors · Last ${termCount} ${termCount === 1 ? "term" : "terms"}`
        : "Recent Professors";

    if (response.professors.length === 0) {
      footer.hidden = true;
      renderEmpty(body, termCount);
      positionPanel();
      return;
    }

    // Check browser local storage for any professors whose ratings were not pre-populated
    const now = Date.now();
    const ratingByProf = new Map<RecentProfessor, RatingResult | null>();
    const missingKeys: string[] = [];
    for (const prof of response.professors) {
      ratingByProf.set(prof, prof.rating);
      if (prof.rating === null && prof.ratingKey !== "") {
        missingKeys.push(prof.ratingKey);
      }
    }

    if (local !== undefined && missingKeys.length > 0) {
      try {
        const stored = await local.get([...new Set(missingKeys)]);
        if (token !== openToken) return;
        for (const prof of response.professors) {
          if (ratingByProf.get(prof) !== null || prof.ratingKey === "") continue;
          const hit = storedResult(stored[prof.ratingKey], now);
          if (hit !== null) ratingByProf.set(prof, hit);
        }
      } catch {
        // continue with uncached misses
      }
    }

    body.textContent = "";
    const list = doc.createElement("ul");
    list.className = "rspr-recent-list";

    const slotByKey = new Map<
      string,
      Array<{ slot: HTMLElement; name: string }>
    >();
    const misses: RatingRequestItem[] = [];
    const seenMiss = new Set<string>();

    for (const prof of response.professors) {
      const li = doc.createElement("li");
      li.className = "rspr-recent-item";

      const info = doc.createElement("div");
      info.className = "rspr-recent-prof";

      const nameEl = doc.createElement("span");
      nameEl.className = "rspr-recent-name";
      nameEl.textContent = prof.name;
      info.append(nameEl);

      const termsText = formatTermsSummary(prof.terms);
      if (termsText !== "") {
        const termsEl = doc.createElement("span");
        termsEl.className = "rspr-recent-terms";
        termsEl.textContent = termsText;
        info.append(termsEl);
      }

      const ratingSlot = doc.createElement("div");
      const current = ratingByProf.get(prof) ?? null;

      if (current !== null) {
        renderRatingSlot(doc, ratingSlot, prof.name, current);
      } else if (prof.ratingKey !== "" && deliverRatings !== undefined) {
        renderRatingSlot(doc, ratingSlot, prof.name, "loading");
        const bucket = slotByKey.get(prof.ratingKey) ?? [];
        bucket.push({ slot: ratingSlot, name: prof.name });
        slotByKey.set(prof.ratingKey, bucket);
        if (!seenMiss.has(prof.ratingKey)) {
          seenMiss.add(prof.ratingKey);
          misses.push({
            key: prof.ratingKey,
            name: prof.name,
            campus: prof.campus ?? course.campus,
            subject: course.subject,
          });
        }
      } else {
        renderRatingSlot(doc, ratingSlot, prof.name, unavailableResult());
      }

      li.append(info, ratingSlot);
      list.append(li);
    }

    body.append(list);

    footer.hidden = false;
    footer.textContent =
      response.totalCount > response.professors.length
        ? `Showing ${response.professors.length} of ${response.totalCount} recent professors · Ratings from Rate My Professors`
        : "Based on recent St. John's terms · Ratings from Rate My Professors";

    positionPanel();

    if (misses.length === 0 || deliverRatings === undefined) return;

    let reply: RatingsResponse | null = null;
    try {
      reply = await deliverRatings({ items: misses });
    } catch {
      reply = null;
    }

    const toStore: { [key: string]: unknown } = {};
    const storeNow = Date.now();
    for (const item of misses) {
      const resolved = reply?.results[item.key] ?? unavailableResult();
      const stored = toStoredRating(resolved, storeNow);
      if (stored !== null) toStore[item.key] = stored;
      if (token === openToken) {
        for (const target of slotByKey.get(item.key) ?? []) {
          if (!target.slot.isConnected) continue;
          renderRatingSlot(doc, target.slot, target.name, resolved);
        }
      }
    }
    if (local !== undefined && Object.keys(toStore).length > 0) {
      void local.set(toStore).catch(() => undefined);
    }
  };

  const loadIntoPanel = async (
    token: number,
    course: CourseSlotInfo,
    titleEl: HTMLElement,
    subtitleEl: HTMLElement,
    body: HTMLElement,
    footer: HTMLElement,
    bypassCache = false,
  ) => {
    const now = Date.now();
    if (!bypassCache && local !== undefined) {
      try {
        const stored = await local.get([course.cacheKey]);
        if (token !== openToken) return;
        const entry = stored[course.cacheKey];
        if (isFreshStoredCourseProfessors(entry, now)) {
          await renderProfessors(
            token,
            course,
            entry.response,
            titleEl,
            subtitleEl,
            body,
            footer,
          );
          return;
        }
      } catch {
        // fall through to worker fetch
      }
    }

    footer.hidden = true;
    renderSkeleton(body);
    positionPanel();

    if (deliverCourse === undefined) {
      renderError(body, () => {
        void loadIntoPanel(
          token,
          course,
          titleEl,
          subtitleEl,
          body,
          footer,
          true,
        );
      });
      positionPanel();
      return;
    }

    let response: CourseProfessorsResponse;
    try {
      response = await deliverCourse({
        subject: course.subject,
        courseNumber: course.courseNumber,
        campus: course.campus,
      });
    } catch {
      response = unavailableCourseProfessors();
    }

    if (response.status === "ok" && local !== undefined) {
      const toStore = toStoredCourseProfessors(response, Date.now());
      if (toStore !== null) {
        void local.set({ [course.cacheKey]: toStore }).catch(() => undefined);
      }
    }

    if (token !== openToken) return;

    if (response.status !== "ok") {
      renderError(body, () => {
        void loadIntoPanel(
          token,
          course,
          titleEl,
          subtitleEl,
          body,
          footer,
          true,
        );
      });
      positionPanel();
      return;
    }

    await renderProfessors(
      token,
      course,
      response,
      titleEl,
      subtitleEl,
      body,
      footer,
    );
  };

  const openFor = (trigger: HTMLButtonElement, course: CourseSlotInfo) => {
    if (openTrigger === trigger && openPanel !== null) {
      close();
      return;
    }
    close();

    const token = ++openToken;
    openTrigger = trigger;
    trigger.setAttribute("aria-expanded", "true");
    trigger.setAttribute("aria-controls", "rspr-recent-panel");
    trigger.classList.add("rspr-open");

    const panel = doc.createElement("div");
    panel.id = "rspr-recent-panel";
    panel.className = "rspr-recent-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-labelledby", "rspr-recent-title");
    panel.tabIndex = -1;

    for (const type of ["click", "mousedown", "mouseup", "keydown"]) {
      panel.addEventListener(type, stopGridEvent);
    }

    const header = doc.createElement("div");
    header.className = "rspr-recent-header";

    const headerMark = doc.createElement("span");
    headerMark.className = "rspr-panel-mark";
    headerMark.setAttribute("aria-hidden", "true");

    const headingWrap = doc.createElement("div");
    headingWrap.className = "rspr-recent-heading-wrap";

    const { codeLine, titleLine } = courseHeadingText(course, null, null);
    const titleEl = doc.createElement("h2");
    titleEl.id = "rspr-recent-title";
    titleEl.className = "rspr-recent-title";
    titleEl.textContent = titleLine ? `${codeLine} · ${titleLine}` : codeLine;

    const subtitleEl = doc.createElement("div");
    subtitleEl.className = "rspr-recent-subtitle";
    subtitleEl.textContent = "Recent Professors";

    headingWrap.append(titleEl, subtitleEl);

    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "rspr-recent-close";
    closeBtn.setAttribute("aria-label", "Close recent professors");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const target = openTrigger;
      close();
      target?.focus();
    });

    header.append(headerMark, headingWrap, closeBtn);

    const body = doc.createElement("div");
    body.className = "rspr-recent-body";

    const footer = doc.createElement("div");
    footer.className = "rspr-recent-footer";
    footer.hidden = true;

    panel.append(header, body, footer);
    doc.body.append(panel);
    openPanel = panel;

    attachGlobalListeners();
    positionPanel();

    void loadIntoPanel(token, course, titleEl, subtitleEl, body, footer);
  };

  const mountTrigger = (
    cell: HTMLElement,
    course: CourseSlotInfo,
  ): HTMLElement => {
    const existing = cell.querySelector<HTMLElement>(":scope > .rspr-recent-chip");
    if (
      existing !== null &&
      existing.getAttribute("data-rspr-course-key") === course.cacheKey
    ) {
      if (!cell.classList.contains("rspr-cell")) {
        cell.classList.add("rspr-cell");
      }
      return existing;
    }
    existing?.remove();

    const chip = doc.createElement("span");
    const hasPrecedingText = (cell.textContent ?? "").trim() !== "";
    chip.className = hasPrecedingText
      ? "rspr-chip rspr-recent-chip rspr-recent-after-text"
      : "rspr-chip rspr-recent-chip";
    chip.setAttribute("data-rspr-course-key", course.cacheKey);

    const row = doc.createElement("span");
    row.className = "rspr-row";

    const mark = doc.createElement("span");
    mark.className = "rspr-mark";
    mark.setAttribute("aria-hidden", "true");

    const button = doc.createElement("button");
    button.type = "button";
    button.className = "rspr-recent-btn";
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-haspopup", "dialog");
    const { codeLine, titleLine } = courseHeadingText(course, null, null);
    button.setAttribute(
      "aria-label",
      `Recent professors for ${titleLine ? `${codeLine} ${titleLine}` : codeLine}`,
    );

    const label = doc.createElement("span");
    label.className = "rspr-recent-label";
    label.textContent = "Recent Professors";

    const chevron = doc.createElement("span");
    chevron.className = "rspr-recent-caret";
    chevron.setAttribute("aria-hidden", "true");

    button.append(label, chevron);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      openFor(button, course);
    });

    for (const type of ["click", "mousedown", "mouseup", "keydown"]) {
      chip.addEventListener(type, stopGridEvent);
    }

    row.append(mark, button);
    chip.append(row);
    cell.appendChild(chip);
    cell.classList.add("rspr-cell");
    return chip;
  };

  const reconcile = () => {
    if (openTrigger !== null && !openTrigger.isConnected) {
      close();
    }
  };

  return {
    mountTrigger,
    reconcile,
    close,
  };
}
