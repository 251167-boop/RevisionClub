"use client";
import { useState, useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import rules from "@/lib/club/rules.cjs";
import { QuestionVisual } from "./question-visual";
import {
  api,
  useData,
  Loading,
  Heading,
  Empty,
  ErrorBox,
  PaperCard,
  Badge,
  ActionForm,
  uploadClubFile,
  reprocessClubFile,
} from "./ui";
const { SUBJECTS, QUESTION_TYPES: QUESTION_TYPE_IDS, stripChoiceLabel } = rules;
const MC_TYPES = new Set(["mc_box", "mc_single_box", "mc_circle"]);
const QUESTION_TYPES = [
  ["mc_box", "MC · A–D with answer boxes"],
  ["mc_single_box", "MC · one answer box"],
  ["mc_circle", "MC · fillable circles"],
  ["answer_space", "Large blank answer space"],
  ["short_answer", "Short answer"],
  ["comprehension", "Comprehension passage"],
  ["fill_blanks", "Fill in the blanks"],
  ["ordering", "Ordering"],
  ["matching", "Matching"],
  ["table", "Table with answer cells"],
];
const QUESTION_TYPE_GROUPS = [
  {
    label: "Multiple Choice",
    types: [
      ["mc_box", "A–D with answer boxes"],
      ["mc_single_box", "One answer box"],
      ["mc_circle", "Fillable circles"],
    ],
  },
  {
    label: "Written Response",
    types: [
      ["answer_space", "Large blank answer space"],
      ["short_answer", "Short answer"],
      ["fill_blanks", "Fill in the blanks"],
    ],
  },
  {
    label: "Structured",
    types: [
      ["comprehension", "Comprehension passage"],
      ["ordering", "Ordering"],
      ["matching", "Matching"],
      ["table", "Table with answer cells"],
    ],
  },
];
function GenerationProgress({ seconds = 0, title, compact = false, readingProgress = "" }) {
  // The provider returns one final response, rather than streamed milestones.
  // Keep this indicator deliberately capped until that response arrives.
  const progress = Math.min(92, 12 + Math.floor(seconds * 0.9));
  const stages = [
    [0, "Preparing your request"],
    [8, "Reviewing the material and instructions"],
    [28, "Drafting questions and marking guidance"],
    [58, "Checking the generated paper"],
  ];
  const activeStage = stages.reduce(
    (current, stage, index) => (seconds >= stage[0] ? index : current),
    0,
  );
  return (
    <section
      className={`generation-progress${compact ? " compact" : ""}`}
      role="status"
      aria-live="polite"
    >
      {!compact && <div className="pulse" />}
      <h2>{title}</h2>
      <div
        className="generation-progress-track"
        role="progressbar"
        aria-label="Generation progress"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={progress}
      >
        <span style={{ width: `${progress}%` }} />
      </div>
      <p className="generation-progress-status">
        {stages[activeStage][1]} <strong>{progress}%</strong>
      </p>
      {!compact && (
        <div className="generation-reading-note">
          <b>{readingProgress || "Your uploaded materials are being prepared."}</b>
          <p>
            Scanned PDFs and images are read here before the paper is generated.
            Keep this page open while text recognition and question drafting run.
          </p>
          <small>
            AI generation often takes 30–90 seconds. {seconds}s elapsed; progress
            stays near the end until the final response is checked.
          </small>
        </div>
      )}
      <ol className="generation-progress-steps">
        {stages.map(([, stage], index) => (
          <li
            key={stage}
            className={
              index < activeStage
                ? "complete"
                : index === activeStage
                  ? "active"
                  : ""
            }
          >
            {index < activeStage ? "✓" : index === activeStage ? "●" : "○"}{" "}
            {stage}
          </li>
        ))}
      </ol>
    </section>
  );
}
function questionType(question) {
  if (QUESTION_TYPE_IDS.includes(question.type)) return question.type;
  return question.options?.length ? "mc_box" : "short_answer";
}
function cleanChoice(value) {
  return stripChoiceLabel
    ? stripChoiceLabel(value)
    : String(value || "").trim();
}
function blankCount(text) {
  return Math.min(12, (String(text || "").match(/_{3,}/g) || []).length || 1);
}
function fillBlankAnswers(value, count) {
  const answers = String(value || "")
    .split(/\s*\|\s*/)
    .slice(0, count);
  return Array.from({ length: count }, (_, index) => answers[index] || "");
}
function tableCellKey(row, column) {
  return `r${row + 1}c${column + 1}`;
}
function paperTable(value) {
  const rows = Math.min(20, Math.max(1, Number(value?.rows) || 3)),
    columns = Math.min(20, Math.max(1, Number(value?.columns) || 3)),
    cells = Array.from({ length: rows * columns }, (_, index) => ({
      content: String(value?.cells?.[index]?.content || ""),
      blank: Boolean(value?.cells?.[index]?.blank),
    }));
  return { rows, columns, cells };
}
function resizePaperTable(value, rows, columns) {
  const current = paperTable(value),
    nextRows = Math.min(20, Math.max(1, Number(rows) || 1)),
    nextColumns = Math.min(20, Math.max(1, Number(columns) || 1));
  return {
    rows: nextRows,
    columns: nextColumns,
    cells: Array.from({ length: nextRows * nextColumns }, (_, index) => {
      const row = Math.floor(index / nextColumns),
        column = index % nextColumns;
      return row < current.rows && column < current.columns
        ? current.cells[row * current.columns + column]
        : { content: "", blank: false };
    }),
  };
}
function tableAnswerValues(value) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && !Array.isArray(parsed) && typeof parsed === "object"
      ? parsed
      : {};
  } catch {
    return {};
  }
}
function tableAnswer(value, values = {}) {
  const table = paperTable(value),
    answers = {};
  table.cells.forEach((cell, index) => {
    if (!cell.blank) return;
    const key = tableCellKey(
      Math.floor(index / table.columns),
      index % table.columns,
    );
    answers[key] = String(values[key] || "").trim();
  });
  return JSON.stringify(answers);
}
const ASPECTS = [
  "Font / typography",
  "Font size",
  "Spacing",
  "Question type",
  "Question layout",
  "Page structure",
  "Header",
  "Footer",
  "Marks placement",
  "Answer-writing spaces",
  "Diagrams / figures",
  "General visual style",
];
export function Library({ community = false }) {
  const [page, setPage] = useState(1),
    [subject, setSubject] = useState("All subjects"),
    [query, setQuery] = useState(""),
    [sort, setSort] = useState("Newest"),
    [difficulty, setDifficulty] = useState("All difficulties"),
    [grade, setGrade] = useState("All years"),
    { data, error } = useData(
      community
        ? `papers?community=true&page=${page}&pageSize=12&q=${encodeURIComponent(query)}&subject=${encodeURIComponent(subject)}&difficulty=${encodeURIComponent(difficulty)}&grade=${encodeURIComponent(grade)}&sort=${encodeURIComponent(sort)}`
        : "papers",
    );
  const search = useSearchParams();
  useEffect(() => {
    setQuery(search.get("q") || "");
  }, [search]);
  if (!data)
    return (
      <>
        <Loading error={error} />
      </>
    );
  const rows = community ? data.items : data,
    filtered = community
      ? rows
      : rows
          .filter(
            (p) =>
              (subject === "All subjects" || p.subject === subject) &&
              (difficulty === "All difficulties" ||
                p.difficulty === difficulty) &&
              (grade === "All years" || p.grade === grade) &&
              [p.title, p.description, p.username, ...(p.topics || [])]
                .join(" ")
                .toLowerCase()
                .includes(query.toLowerCase()),
          )
          .sort((a, b) =>
            sort === "Rating"
              ? (b.rating || 0) - (a.rating || 0)
              : sort === "Most attempted"
                ? b.attempts - a.attempts
                : 0,
          );
  return (
    <>
      <Heading
        eyebrow={
          community ? "MADE TO BE SHARED" : "YOUR PERSONAL PAPER LIBRARY"
        }
        title={community ? "Community papers." : "Your next good practice."}
        description={
          community
            ? "Discover practice papers published by fellow students."
            : "From your first draft to your next breakthrough."
        }
      >
        <Link href="/papers/create" className="button">
          ＋ Create a paper
        </Link>
      </Heading>
      <div className="toolbar">
        <input
          aria-label="Search papers"
          placeholder="Search title, topic or creator…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
        />
        <select
          aria-label="Filter subject"
          value={subject}
          onChange={(e) => {
            setSubject(e.target.value);
            setPage(1);
          }}
        >
          <option>All subjects</option>
          {SUBJECTS.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select
          aria-label="Filter difficulty"
          value={difficulty}
          onChange={(e) => {
            setDifficulty(e.target.value);
            setPage(1);
          }}
        >
          {["All difficulties", "Foundation", "Standard", "Challenging"].map(
            (x) => (
              <option key={x}>{x}</option>
            ),
          )}
        </select>
        <select
          aria-label="Filter year"
          value={grade}
          onChange={(e) => {
            setGrade(e.target.value);
            setPage(1);
          }}
        >
          <option>All years</option>
          {[...new Set(rows.map((p) => p.grade).filter(Boolean))]
            .sort()
            .map((x) => (
              <option key={x}>{x}</option>
            ))}
        </select>
        <select
          aria-label="Sort papers"
          value={sort}
          onChange={(e) => {
            setSort(e.target.value);
            setPage(1);
          }}
        >
          <option>Newest</option>
          <option>Rating</option>
          <option>Most attempted</option>
        </select>
        <Link className="text-link" href="/results">
          My results →
        </Link>
      </div>
      {filtered.length ? (
        <>
          <div className="paper-grid">
            {filtered.map((p) => (
              <PaperCard key={p.id} paper={p} />
            ))}
          </div>
          {community && data.pages > 1 && (
            <nav className="pagination" aria-label="Community paper pages">
              <button
                className="secondary"
                disabled={page === 1}
                onClick={() => setPage((value) => value - 1)}
              >
                ← Previous
              </button>
              <span aria-live="polite">
                Page {data.page} of {data.pages} · {data.total} papers
              </span>
              <button
                className="secondary"
                disabled={page === data.pages}
                onClick={() => setPage((value) => value + 1)}
              >
                Next →
              </button>
            </nav>
          )}
        </>
      ) : (
        <Empty
          title={
            community
              ? rows.length
                ? "No papers match these filters."
                : "Good practice is worth sharing."
              : rows.length
                ? "No papers match these filters."
                : "Your first paper starts here."
          }
          href="/papers/create"
          label="Create a paper"
        >
          {community
            ? "Published papers will appear here. Private papers stay private."
            : "Upload your notes or write your own questions."}
        </Empty>
      )}
    </>
  );
}
function Upload({ purpose, onAdd, deferOcr = false }) {
  const [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(""),
    [error, setError] = useState("");
  async function upload(files) {
    setBusy(true);
    setProgress("");
    setError("");
    try {
      for (const file of Array.from(files)) {
        onAdd(
          await uploadClubFile(file, purpose, {
            onProgress: setProgress,
            deferOcr,
          }),
        );
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
      setProgress("");
    }
  }
  return (
    <>
      <label
        className="upload-zone"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          upload(e.dataTransfer.files);
        }}
      >
        <span className="upload-icon">↥</span>
        <b>
          {busy
            ? progress || "Uploading…"
            : purpose === "Revision Material"
              ? "Drag your revision materials here"
              : `Upload ${purpose.toLowerCase()}`}
        </b>
        <span>
          or click to browse · PDF, DOCX, PPTX, TXT, images · up to 10 MB each
        </span>
        <input
          aria-label={purpose}
          type="file"
          multiple
          disabled={busy}
          accept=".pdf,.docx,.pptx,.txt,.png,.jpg,.jpeg,.webp"
          onChange={(e) => upload(e.target.files)}
        />
      </label>
      <p className="muted small">
        Word and PowerPoint imports use text only. Use PDF when diagrams,
        equations or sample formatting matter.
      </p>
      <ErrorBox error={error} />
    </>
  );
}
const initial = {
  title: "",
  subject: "Maths",
  description: "",
  totalMarks: 20,
  duration: 30,
  difficulty: "Standard",
  grade: "Form 2",
  language: "English",
  questionCount: 5,
  pages: 2,
  onlySources: false,
  generateKey: true,
  sampleAspects: [],
};
export function CreatePaper() {
  const router = useRouter(),
    search = useSearchParams();
  const [settings, setSettings] = useState(initial),
    [files, setFiles] = useState([]),
    [content, setContent] = useState(null),
    [key, setKey] = useState([]),
    [busy, setBusy] = useState(""),
    [busySeconds, setBusySeconds] = useState(0),
    [readingProgress, setReadingProgress] = useState(""),
    [aiRequestActive, setAiRequestActive] = useState(false),
    [error, setError] = useState(""),
    [mode, setMode] = useState("ai"),
    [composerOpen, setComposerOpen] = useState(false),
    [composerBlocks, setComposerBlocks] = useState([]),
    [composerDetails, setComposerDetails] = useState(""),
    [composerFont, setComposerFont] = useState("Default"),
    [composerFontSize, setComposerFontSize] = useState("12"),
    [generatedFormat, setGeneratedFormat] = useState(null);
  const { data: viewer } = useData("dashboard");
  const groupId = search.get("group");
  const { data: group } = useData(groupId ? "groups/" + groupId : null);
  const allowed = group
    ? group.subjects.filter(
        (s) =>
          group.role !== "Member" ||
          group.members
            .find((m) => m.id === viewer?.user.id)
            ?.subjects.includes(s),
      )
    : SUBJECTS;
  const [keySource, setKeySource] = useState("Human-provided answer key");
  const [draftLoading, setDraftLoading] = useState(true),
    [draftMessage, setDraftMessage] = useState("");
  useEffect(() => {
    if (!busy || !aiRequestActive) {
      setBusySeconds(0);
      return;
    }
    const started = Date.now();
    setBusySeconds(0);
    const timer = window.setInterval(
      () => setBusySeconds(Math.floor((Date.now() - started) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [busy, aiRequestActive]);
  useEffect(() => {
    let active = true;
    setDraftLoading(true);
    api(
      "paper-draft" + (groupId ? "?group=" + encodeURIComponent(groupId) : ""),
    )
      .then((d) => {
        if (!active) return;
        if (d) {
          setSettings({ ...initial, ...d.settings });
          if (Array.isArray(d.settings?.composerPreferences?.blocks))
            setComposerBlocks(d.settings.composerPreferences.blocks);
          if (d.settings?.composerPreferences?.details)
            setComposerDetails(d.settings.composerPreferences.details);
          if (d.settings?.composerPreferences?.font)
            setComposerFont(d.settings.composerPreferences.font);
          if (d.settings?.composerPreferences?.fontSize)
            setComposerFontSize(String(d.settings.composerPreferences.fontSize));
          if (d.content && d.settings?.composerPreferences)
            setGeneratedFormat({
              font: d.settings.composerPreferences.font || "Default",
              fontSize: String(d.settings.composerPreferences.fontSize || 12),
            });
          setFiles(d.files);
          setContent(d.content);
          setKey(d.answerKey);
          setKeySource(d.keySource);
          setDraftMessage("Your saved draft has been restored.");
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setDraftLoading(false);
      });
    return () => {
      active = false;
    };
  }, [groupId]);
  async function saveDraft() {
    setError("");
    setBusy("Saving your private draft");
    try {
      await api("paper-draft", {
        groupId,
        draft: { settings, files, content, answerKey: key, keySource },
      });
      setDraftMessage("Draft saved. You can return to it from this account.");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }

  const set = (name, value) => setSettings((s) => ({ ...s, [name]: value }));
  async function generate(composer = false) {
    setError("");
    setAiRequestActive(false);
    setComposerOpen(false);
    setBusy("Analysing materials and generating your paper");
    try {
      let readyFiles = [...files];
      const unreadSources = readyFiles.filter(
        (file) =>
          !file.hasExtracted &&
          (file.mime === "application/pdf" ||
            String(file.mime || "").startsWith("image/")),
      );
      for (let index = 0; index < unreadSources.length; index++) {
        const file = unreadSources[index];
        setReadingProgress(
          `Reading source material ${index + 1} of ${unreadSources.length}…`,
        );
        const extracted = await reprocessClubFile(file, {
          onProgress: setReadingProgress,
        });
        readyFiles = readyFiles.map((item) =>
          String(item.id) === String(file.id)
            ? { ...item, ...extracted }
            : item,
        );
        setFiles(readyFiles);
      }
      setReadingProgress("");
      const counts = composer
        ? composerBlocks.reduce((sum, block) => sum + block.count, 0)
        : settings.questionCount;
      const typePlan = composer
        ? composerBlocks
            .map((block) => {
              const label = QUESTION_TYPES.find(([id]) => id === block.type)?.[1];
              return `${block.count} question(s) of type ${block.type} (${label}), starting on page ${block.page}`;
            })
            .join("; ")
        : "";
      const instructions = [
        settings.description,
        composer && typePlan ? `Requested question layout: ${typePlan}.` : "",
        composer && composerDetails ? `Additional requirements: ${composerDetails}` : "",
        composer
          ? `Format preference: ${composerFont} font, ${composerFontSize} pt. Use approximately ${settings.pages} pages.`
          : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      setReadingProgress("Source text is ready. Generating your paper now…");
      setAiRequestActive(true);
      const p = await api("generate", {
        ...settings,
        description: instructions,
        questionCount: counts,
        groupId,
        fileIds: readyFiles.map((f) => f.id),
      });
      if (composer) {
        const assignedPages = composerBlocks.flatMap((block) =>
          Array.from({ length: block.count }, () => block.page),
        );
        p.questions = p.questions.map((question, index) => ({
          ...question,
          page: assignedPages[index] || question.page,
        }));
        setGeneratedFormat({ font: composerFont, fontSize: composerFontSize });
        setSettings((current) => ({
          ...current,
          questionCount: counts,
          description: instructions,
          composerPreferences: {
            font: composerFont,
            fontSize: Number(composerFontSize),
            blocks: composerBlocks,
            details: composerDetails,
          },
        }));
      }
      setContent(p);
      setDraftMessage(
        "Generated paper saved as a private draft. Save draft again after editing.",
      );
      setKey(settings.generateKey ? p.answerKey : []);
      setKeySource("AI-generated marking scheme");
      if (!settings.title)
        set(
          "title",
          p.title || `${settings.grade} ${settings.subject} — Practice Paper`,
        );
    } catch (e) {
      setError(e.message);
    } finally {
      setAiRequestActive(false);
      setBusy("");
    }
  }
  async function save() {
    setError("");
    const emptyQuestion = content?.questions.find(
      (question) => !String(question.text || "").trim(),
    );
    if (emptyQuestion) {
      setError(`Add question text to question ${emptyQuestion.id} before saving.`);
      return;
    }
    const hasAnswerKey = key.some((entry) => String(entry.answer || "").trim());
    if (
      hasAnswerKey &&
      key.some((entry) => !String(entry.answer || "").trim())
    ) {
      setError(
        "Complete every answer key entry, or clear the answers to save without an answer key.",
      );
      return;
    }
    setBusy("Saving your paper and linked answer key");
    try {
      const r = await api("papers", {
        ...settings,
        groupId,
        fileIds: files.map((f) => f.id),
        content,
        answerKey: hasAnswerKey ? key : null,
        keySource,
      });
      router.push("/papers/" + r.paperId);
    } catch (e) {
      setError(e.message);
      setBusy("");
    }
  }
  return (
    <>
      <Heading
        eyebrow="TEST PAPERS / CREATE"
        title="Make it your own."
        description="Bring your materials. Build the practice you need."
      >
        <button
          className="secondary"
          disabled={draftLoading || !!busy}
          onClick={saveDraft}
        >
          Save draft
        </button>
      </Heading>
      {draftMessage && (
        <p role="status" className="notice">
          {draftMessage}
        </p>
      )}
      <div className="stepper">
        <span className={!busy && !content ? "current" : ""}>01 Materials & brief</span>
        <span className={busy ? "current" : ""}>02 Read & generate</span>
        <span className={content ? "current" : ""}>03 Preview & save</span>
      </div>
      <ErrorBox error={error} />
      {draftLoading ? (
        <Loading />
      ) : busy ? (
        <section className="generation-screen" role="status">
          {busy === "Analysing materials and generating your paper" ? (
            <GenerationProgress
              title="Generating your paper"
              seconds={busySeconds}
              readingProgress={readingProgress}
            />
          ) : (
            <>
              <div className="pulse" />
              <h2>{busy}…</h2>
            </>
          )}
        </section>
      ) : content ? (
        <>
          <label className="card">
            Paper title
            <input
              value={settings.title}
              onChange={(e) => set("title", e.target.value)}
            />
          </label>
          <PaperEditor
            content={content}
            format={generatedFormat}
            setContent={setContent}
            answerKey={key}
            setAnswerKey={setKey}
            onGenerateImage={(question) =>
              api("generate-image", {
                subject: settings.subject,
                questionId: question.id,
                questionText: question.text,
                visual: question.visual,
              })
            }
            onUploadImage={async (question, file) => {
              const uploaded = await uploadClubFile(file, "Question Figure");
              return {
                ...question.visual,
                assetId: uploaded.id,
                assetMime: file.type,
                status: "ready",
              };
            }}
            onRegenerate={async (questionIds) => {
              const next = await api("regenerate", {
                ...settings,
                groupId,
                fileIds: files.map((f) => f.id),
                content,
                answerKey: key,
                questionIds,
              });
              setKeySource("AI-generated marking scheme");
              setDraftMessage(
                "Regenerated questions saved in your private draft. Review the new questions and answers.",
              );
              return next;
            }}
          />
          <div className="sticky-actions">
            <button className="secondary" onClick={() => setContent(null)}>
              ← Back to brief
            </button>
            <button onClick={save}>Save to My Papers →</button>
          </div>
        </>
      ) : (
        <div className="create-layout">
          <div className="stack">
            <section className="card">
              <div className="section-heading">
                <h2>
                  <span className="step-number">01</span> Your source material
                </h2>
                <Badge>START HERE</Badge>
              </div>
              <Upload
                purpose="Revision Material"
                deferOcr
                onAdd={(f) => setFiles((x) => [...x, f])}
              />
              <div className="file-list">
                {files
                  .filter((f) => f.purpose === "Revision Material")
                  .map((f) => (
                    <div key={f.id}>
                      <span>
                        ▤ {f.name}
                        <small>{f.status}</small>
                      </span>
                      {(f.mime === "application/pdf" ||
                        String(f.mime || "").startsWith("image/")) &&
                      !f.hasExtracted ? (
                        <small className="source-read-reminder">Text will be read when you generate the paper</small>
                      ) : null}
                      <button
                        className="icon-button"
                        disabled={!!busy}
                        onClick={() =>
                          setFiles((x) => x.filter((v) => v.id !== f.id))
                        }
                        aria-label={"Remove " + f.name}
                      >
                        ×
                      </button>
                    </div>
                  ))}
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={settings.onlySources}
                  onChange={(e) => set("onlySources", e.target.checked)}
                />
                Only use uploaded materials
              </label>
            </section>
            <section className="card">
              <h2>
                <span className="step-number">02</span> The paper brief
              </h2>
              <label>
                Paper title
                <input
                  placeholder="e.g. Form 2 Geography — The Water Cycle"
                  value={settings.title}
                  onChange={(e) => set("title", e.target.value)}
                />
              </label>
              <label>Subject</label>
              <div className="chips">
                {SUBJECTS.map((s) => (
                  <button
                    className={
                      "chip " + (settings.subject === s ? "selected" : "")
                    }
                    key={s}
                    onClick={() => set("subject", s)}
                    disabled={group && !allowed.includes(s)}
                  >
                    {s}
                  </button>
                ))}
              </div>
              {group && (
                <p className="muted">
                  Creating for {group.name}. Member subject access is checked
                  when generating and saving.
                </p>
              )}
              <label>
                What would you like to practise?
                <textarea
                  rows={5}
                  placeholder="Create a 20-mark Form 2 paper. Include short answers and structured questions, based on my notes…"
                  value={settings.description}
                  onChange={(e) => set("description", e.target.value)}
                />
              </label>
            </section>
            <section className="card">
              <h2>
                <span className="step-number">03</span> Format & marking{" "}
                <span className="muted small">OPTIONAL</span>
              </h2>
              <Upload
                purpose="Sample Paper"
                deferOcr
                onAdd={(f) => setFiles((x) => [...x, f])}
              />
              <p className="muted">
                Choose only the sample characteristics you want to follow.
              </p>
              <div className="chips">
                {ASPECTS.map((s) => (
                  <button
                    key={s}
                    className={
                      "chip " +
                      (settings.sampleAspects.includes(s) ? "selected" : "")
                    }
                    onClick={() =>
                      set(
                        "sampleAspects",
                        settings.sampleAspects.includes(s)
                          ? settings.sampleAspects.filter((x) => x !== s)
                          : [...settings.sampleAspects, s],
                      )
                    }
                  >
                    {s}
                  </button>
                ))}
              </div>
              <Upload
                purpose="Answer Key / Marking Scheme"
                deferOcr
                onAdd={(f) => setFiles((x) => [...x, f])}
              />
              {files
                .filter((f) => f.purpose !== "Revision Material")
                .map((f) => (
                  <p key={f.id} className="muted">
                    ▤ {f.name} · {f.purpose}
                  </p>
                ))}
            </section>
          </div>
          <aside className="stack">
            <section className="card settings-card">
              <div className="eyebrow">THE DETAILS</div>
              <h2>Paper settings</h2>
              <div className="form-grid">
                {[
                  ["Total marks", "totalMarks", 1, 300],
                  ["Duration (mins)", "duration", 5, 180],
                  ["Questions", "questionCount", 1, 40],
                  ["Pages", "pages", 1, 30],
                ].map(([label, name, min, max]) => (
                  <label key={name}>
                    {label}
                    <input
                      type="number"
                      min={min}
                      max={max}
                      value={settings[name]}
                      onChange={(e) => set(name, Number(e.target.value))}
                    />
                  </label>
                ))}
              </div>
              <label>
                Difficulty
                <select
                  value={settings.difficulty}
                  onChange={(e) => set("difficulty", e.target.value)}
                >
                  <option>Foundation</option>
                  <option>Standard</option>
                  <option>Challenging</option>
                </select>
              </label>
              <label>
                Form / year
                <input
                  value={settings.grade}
                  onChange={(e) => set("grade", e.target.value)}
                />
              </label>
              <label>
                Language
                <select
                  value={settings.language}
                  onChange={(e) => set("language", e.target.value)}
                >
                  <option>English</option>
                  <option>Traditional Chinese</option>
                  <option>Simplified Chinese</option>
                </select>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={settings.generateKey}
                  onChange={(e) => set("generateKey", e.target.checked)}
                />
                Generate Answer Key
              </label>
              <button
                className="secondary full composer-expand-button"
                onClick={() => setComposerOpen(true)}
              >
                ⛶ Expand paper workspace
              </button>
              <button className="full" onClick={() => generate(false)}>
                ✦ Generate paper
              </button>
              <p className="muted small">
                AI generation requires a configured Gemini key. Always review
                questions and the marking scheme.
              </p>
            </section>
            <section className="card warm">
              <h3>Prefer to write it yourself?</h3>
              <p className="muted">
                Create a manual paper and add your own marking scheme. No AI key
                needed.
              </p>
              <button
                className="secondary full"
                onClick={() => {
                  if (!settings.title)
                    set("title", `${settings.subject} — Practice Paper`);
                  setContent({
                    instructions:
                      "Answer all questions. Show your working where appropriate.",
                    duration: settings.duration,
                    questions: [
                      {
                        id: "1",
                        type: "short_answer",
                        text: "",
                        passage: "",
                        marks: 4,
                        page: 1,
                        space: 4,
                        lineSpacing: 7,
                        topic: "General",
                        options: [],
                        items: [],
                      },
                    ],
                  });
                  setKey([
                    {
                      questionId: "1",
                      answer: "",
                      rubric: "",
                      alternatives: [],
                    },
                  ]);
                }}
              >
                Write a manual paper →
              </button>
            </section>
          </aside>
        </div>
      )}
      {composerOpen && !content && !busy && (
        <PaperComposer
          pages={settings.pages}
          blocks={composerBlocks}
          setBlocks={setComposerBlocks}
          details={composerDetails}
          setDetails={setComposerDetails}
          font={composerFont}
          setFont={setComposerFont}
          fontSize={composerFontSize}
          setFontSize={setComposerFontSize}
          onChangePageCount={(count) => set("pages", count)}
          onClose={() => setComposerOpen(false)}
          onGenerate={() => generate(true)}
          disabled={!!busy}
        />
      )}
    </>
  );
}
function PaperComposer({
  pages,
  blocks,
  setBlocks,
  details,
  setDetails,
  font,
  setFont,
  fontSize,
  setFontSize,
  onChangePageCount,
  onClose,
  onGenerate,
  disabled,
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState({});
  const [pageSettings, setPageSettings] = useState({});
  function update(id, patch) {
    setBlocks((current) =>
      current.map((block) => (block.id === id ? { ...block, ...patch } : block)),
    );
  }
  function addBlock(type = "short_answer", page = 1, beforeId = "") {
    setBlocks((current) => {
      let suffix = 1;
      while (current.some((item) => item.id === `paper-question-${suffix}`))
        suffix++;
      const block = {
        id: `paper-question-${suffix}`,
        type,
        count: 1,
        page,
      };
      const target = current.findIndex((item) => item.id === beforeId);
      if (target < 0) return [...current, block];
      return [...current.slice(0, target), block, ...current.slice(target)];
    });
  }
  function moveBlock(id, direction) {
    setBlocks((current) => {
      const from = current.findIndex((item) => item.id === id);
      const to = from + direction;
      if (from < 0 || to < 0 || to >= current.length) return current;
      const next = [...current];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  }
  function moveBlockBefore(id, beforeId) {
    setBlocks((current) => {
      const from = current.findIndex((item) => item.id === id);
      const to = current.findIndex((item) => item.id === beforeId);
      if (from < 0 || to < 0 || from === to) return current;
      const next = [...current];
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return next;
    });
  }
  function movePage(page, direction) {
    const target = page + direction;
    if (target < 1 || target > pages) return;
    setBlocks((current) => current.map((block) => ({
      ...block,
      page: block.page === page ? target : block.page === target ? page : block.page,
    })));
    setPageSettings((current) => {
      const next = { ...current };
      [next[page], next[target]] = [next[target], next[page]];
      return next;
    });
  }
  function duplicatePage(page) {
    if (pages >= 30) return;
    setBlocks((current) => {
      const occupied = new Set(current.map((block) => block.id));
      let suffix = 1;
      const copies = current.filter((block) => block.page === page).map((block) => {
        let id;
        do { id = `paper-question-${suffix++}`; } while (occupied.has(id));
        occupied.add(id);
        return { ...block, id, page: page + 1 };
      });
      return [
        ...current.map((block) => block.page > page ? { ...block, page: block.page + 1 } : block),
        ...copies,
      ];
    });
    setPageSettings((current) => {
      const next = { ...current };
      for (let index = pages; index > page; index -= 1) {
        if (next[index]) next[index + 1] = next[index];
      }
      if (next[page]) next[page + 1] = { ...next[page] };
      return next;
    });
    onChangePageCount(pages + 1);
  }
  function deletePage(page) {
    if (pages <= 1) return;
    const destination = page > 1 ? page - 1 : 2;
    setBlocks((current) => current.flatMap((block) => {
      if (block.page === page) return [{ ...block, page: destination > page ? destination - 1 : destination }];
      if (block.page > page) return [{ ...block, page: block.page - 1 }];
      return [block];
    }));
    setPageSettings((current) => {
      const next = {};
      for (let index = 1; index <= pages; index += 1) {
        if (index !== page && current[index]) next[index > page ? index - 1 : index] = current[index];
      }
      return next;
    });
    onChangePageCount(pages - 1);
  }
  function updatePageSettings(page, patch) {
    setPageSettings((current) => ({
      ...current,
      [page]: { size: "A4", orientation: "portrait", margins: "normal", ...current[page], ...patch },
    }));
  }
  function beginToolboxDrag(event, type) {
    event.dataTransfer.setData("application/x-revision-question-type", type);
    event.dataTransfer.effectAllowed = "copy";
  }
  function beginQuestionDrag(event, id) {
    event.stopPropagation();
    event.dataTransfer.setData("text/plain", id);
    event.dataTransfer.effectAllowed = "move";
  }
  function dropOnPage(event, page) {
    event.preventDefault();
    const type = event.dataTransfer.getData("application/x-revision-question-type");
    if (type) {
      addBlock(type, page);
      return;
    }
    const id = event.dataTransfer.getData("text/plain");
    if (id) update(id, { page });
  }
  function dropOnQuestion(event, page, targetId) {
    event.preventDefault();
    event.stopPropagation();
    const type = event.dataTransfer.getData("application/x-revision-question-type");
    if (type) {
      addBlock(type, page, targetId);
      return;
    }
    const id = event.dataTransfer.getData("text/plain");
    if (id) {
      update(id, { page });
      if (id !== targetId) moveBlockBefore(id, targetId);
    }
  }
  return (
    <section className="paper-composer" aria-label="Expanded paper workspace">
      <div className="composer-paper-area">
        <header className="composer-toolbar">
          <div>
            <b>Paper workspace</b>
            <span>Arrange question types across your pages</span>
          </div>
          <div className="composer-toolbar-controls">
            <button className="secondary" onClick={() => onChangePageCount(Math.min(30, Number(pages) + 1))} disabled={pages >= 30}>
              + Add page
            </button>
            <label>
              Font
              <select value={font} onChange={(event) => setFont(event.target.value)}>
                <option>Default</option>
                <option>Times New Roman</option>
                <option>Arial</option>
              </select>
            </label>
            <label>
              Size
              <select value={fontSize} onChange={(event) => setFontSize(event.target.value)}>
                {[10, 11, 12, 13, 14, 16].map((size) => (
                  <option key={size} value={size}>{size} pt</option>
                ))}
              </select>
            </label>
            <button className="icon-button composer-close" aria-label="Close expanded workspace" onClick={onClose}>×</button>
          </div>
        </header>
        <div className="composer-pages" style={{
          "--composer-font-size": `${fontSize}px`,
          "--composer-font": font === "Times New Roman"
            ? '"Times New Roman", Times, serif'
            : font === "Arial"
              ? "Arial, Helvetica, sans-serif"
              : "Georgia, serif",
        }}>
          {Array.from({ length: Math.max(1, Number(pages) || 1) }, (_, index) => {
            const page = index + 1;
            const pageBlocks = blocks.filter((block) => block.page === page);
            const currentPageSettings = { size: "A4", orientation: "portrait", margins: "normal", ...pageSettings[page] };
            return (
              <article
                className="composer-page"
                key={page}
                style={{
                  "--composer-page-aspect": currentPageSettings.orientation === "landscape"
                    ? (currentPageSettings.size === "Letter" ? "11 / 8.5" : "297 / 210")
                    : (currentPageSettings.size === "Letter" ? "8.5 / 11" : "210 / 297"),
                  "--composer-page-padding": currentPageSettings.margins === "narrow" ? "10px" : currentPageSettings.margins === "wide" ? "22px" : "15px",
                }}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => dropOnPage(event, page)}
                aria-label={`Paper page ${page}, drop question types here`}
              >
                <header className="composer-page-header">
                  <span>PAGE {page}</span>
                  <small>{pageBlocks.length ? `${pageBlocks.length} question group${pageBlocks.length === 1 ? "" : "s"}` : "Drop a question box here"}</small>
                  <details className="composer-page-menu">
                    <summary aria-label={`Page ${page} controls`} title="Page controls">•••</summary>
                    <div className="composer-page-menu-panel">
                      <button type="button" onClick={() => duplicatePage(page)} disabled={pages >= 30}>Duplicate page</button>
                      <button type="button" onClick={() => movePage(page, -1)} disabled={page === 1}>Move page up</button>
                      <button type="button" onClick={() => movePage(page, 1)} disabled={page >= pages}>Move page down</button>
                      <details className="composer-page-settings">
                        <summary>Page settings</summary>
                        <label>Paper size<select value={currentPageSettings.size} onChange={(event) => updatePageSettings(page, { size: event.target.value })}><option>A4</option><option>Letter</option></select></label>
                        <label>Orientation<select value={currentPageSettings.orientation} onChange={(event) => updatePageSettings(page, { orientation: event.target.value })}><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select></label>
                        <label>Margins<select value={currentPageSettings.margins} onChange={(event) => updatePageSettings(page, { margins: event.target.value })}><option value="narrow">Narrow</option><option value="normal">Normal</option><option value="wide">Wide</option></select></label>
                      </details>
                      <button type="button" className="danger" onClick={() => deletePage(page)} disabled={pages <= 1}>Delete page</button>
                    </div>
                  </details>
                </header>
                <div className="composer-page-body">
                  {pageBlocks.length ? pageBlocks.map((block) => {
                    const label = QUESTION_TYPES.find(([id]) => id === block.type)?.[1] || block.type;
                    const blockIndex = blocks.findIndex((item) => item.id === block.id);
                    return (
                      <section
                        className="composer-page-block"
                        key={block.id}
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={(event) => dropOnQuestion(event, page, block.id)}
                      >
                        <header className="composer-page-block-heading">
                          <button
                            type="button"
                            className="composer-drag-handle"
                            draggable
                            aria-label={`Drag to reorder ${label}`}
                            title="Drag to reorder"
                            onDragStart={(event) => beginQuestionDrag(event, block.id)}
                          >
                            ⠿
                          </button>
                          <b>{label}</b>
                          <button type="button" className="composer-order-button" aria-label={`Move ${label} up`} disabled={blockIndex <= 0} onClick={() => moveBlock(block.id, -1)}>↑</button>
                          <button type="button" className="composer-order-button" aria-label={`Move ${label} down`} disabled={blockIndex < 0 || blockIndex >= blocks.length - 1} onClick={() => moveBlock(block.id, 1)}>↓</button>
                          <button type="button" className="composer-remove-button" aria-label={`Remove ${label}`} onClick={() => setBlocks((current) => current.filter((item) => item.id !== block.id))}>×</button>
                        </header>
                        <div className="composer-slider-row">
                          <input
                            aria-label={`${label} question count`}
                            type="number"
                            min="1"
                            max="10"
                            value={block.count}
                            onChange={(event) => update(block.id, { count: Math.min(10, Math.max(1, Number(event.target.value) || 1)) })}
                          />
                          <input
                            aria-label={`${label} question count slider`}
                            type="range"
                            min="1"
                            max="10"
                            value={block.count}
                            onChange={(event) => update(block.id, { count: Number(event.target.value) })}
                          />
                          <output>{block.count}</output>
                        </div>
                      </section>
                    );
                  }) : <p>Your generated questions will be laid out here.</p>}
                </div>
              </article>
            );
          })}
        </div>
      </div>
      <aside className="composer-controls">
        <div className="composer-controls-heading">
          <div className="eyebrow">BUILD YOUR PAPER</div>
          <h2>Question mix</h2>
          <p>Drag a question type onto a page. Its detailed card appears on the paper.</p>
        </div>
        <div className="composer-toolbox" aria-label="Question type toolbox">
          {QUESTION_TYPE_GROUPS.map(({ label: groupLabel, types }) => (
            <details
              className="composer-toolbox-group"
              key={groupLabel}
              open={Boolean(openGroups[groupLabel])}
              onToggle={(event) => setOpenGroups((current) => ({ ...current, [groupLabel]: event.currentTarget.open }))}
            >
              <summary><span>{groupLabel}</span><small>{types.length} types</small></summary>
              <div className="composer-toolbox-group-items">
                {types.map(([type, itemLabel]) => (
                  <div
                    className="composer-toolbox-item"
                    key={type}
                    draggable
                    onDragStart={(event) => beginToolboxDrag(event, type)}
                  >
                    <span className="composer-toolbox-grip" aria-hidden="true">⠿</span>
                    <span>{itemLabel}</span>
                    <button
                      type="button"
                      className="composer-toolbox-add"
                      aria-label={`Add ${itemLabel} to page 1`}
                      onClick={() => addBlock(type)}
                    >+
                    </button>
                  </div>
                ))}
              </div>
            </details>
          ))}
        </div>
        <div className="composer-more-details">
          <button className="composer-details-toggle" aria-expanded={detailsOpen} onClick={() => setDetailsOpen((open) => !open)}>
            <span>{detailsOpen ? "⌄" : "›"}</span> More details <small>Personalize your paper</small>
          </button>
          {detailsOpen && <textarea rows={4} value={details} onChange={(event) => setDetails(event.target.value)} placeholder="e.g. Include a real-life context, use vocabulary from Chapter 3, or avoid calculator questions." />}
        </div>
        <div className="composer-generate-wrap">
          <button className="full" onClick={onGenerate} disabled={disabled || blocks.length === 0}>✦ Generate paper</button>
          <p>{blocks.length} question type{blocks.length === 1 ? "" : "s"} · review the generated paper before saving.</p>
        </div>
      </aside>
    </section>
  );
}
function NumberStepper({ label, value, min, max, unit, onChange }) {
  const number = Math.min(max, Math.max(min, Number(value) || min));
  return (
    <div className="number-stepper">
      <span>{label}</span>
      <div>
        <button
          type="button"
          aria-label={`Decrease ${label.toLowerCase()}`}
          disabled={number <= min}
          onClick={() => onChange(number - 1)}
        >
          −
        </button>
        <output aria-label={label}>
          {number}
          {unit ? ` ${unit}` : ""}
        </output>
        <button
          type="button"
          aria-label={`Increase ${label.toLowerCase()}`}
          disabled={number >= max}
          onClick={() => onChange(number + 1)}
        >
          +
        </button>
      </div>
    </div>
  );
}
function TableSizePicker({ rows, columns, onSelect }) {
  const [hovered, setHovered] = useState({ rows, columns }),
    [visible, setVisible] = useState({
      rows: Math.max(10, rows),
      columns: Math.max(10, columns),
    });
  useEffect(() => {
    setHovered({ rows, columns });
    setVisible({ rows: Math.max(10, rows), columns: Math.max(10, columns) });
  }, [rows, columns]);
  function hover(cellRows, cellColumns) {
    setHovered({ rows: cellRows, columns: cellColumns });
    setVisible((current) => ({
      rows:
        cellRows === current.rows && current.rows < 20
          ? Math.min(20, current.rows + 2)
          : current.rows,
      columns:
        cellColumns === current.columns && current.columns < 20
          ? Math.min(20, current.columns + 2)
          : current.columns,
    }));
  }
  return (
    <div
      className="table-size-picker"
      onMouseLeave={() => setHovered({ rows, columns })}
    >
      <div className="table-size-picker-label" aria-live="polite">
        {hovered.columns} × {hovered.rows} <span>columns × rows</span>
      </div>
      <div
        className="table-size-grid"
        role="grid"
        aria-label="Table size"
        style={{ gridTemplateColumns: `repeat(${visible.columns}, 12px)` }}
      >
        {Array.from({ length: visible.rows }, (_, row) =>
          Array.from({ length: visible.columns }, (_, column) => {
            const cellRows = row + 1,
              cellColumns = column + 1,
              active =
                cellRows <= hovered.rows && cellColumns <= hovered.columns;
            return (
              <button
                type="button"
                role="gridcell"
                className={active ? "selected" : ""}
                aria-label={`${cellColumns} columns by ${cellRows} rows`}
                aria-selected={
                  cellRows <= rows && cellColumns <= columns ? "true" : "false"
                }
                key={`${cellRows}-${cellColumns}`}
                onPointerEnter={() => hover(cellRows, cellColumns)}
                onPointerMove={(event) => {
                  if (event.buttons) hover(cellRows, cellColumns);
                }}
                onFocus={() => hover(cellRows, cellColumns)}
                onClick={() => onSelect(cellRows, cellColumns)}
              />
            );
          }),
        )}
      </div>
    </div>
  );
}
function QuestionEditorCard({
  question: q,
  index,
  pageQuestionCount,
  totalQuestions,
  answer,
  editing,
  canRegenerate,
  visualBusy,
  hasPageBreak,
  onEdit,
  onRegenerate,
  onGenerateImage,
  onUploadImage,
  onQuestion,
  onChoices,
  onTable,
  onType,
  onKey,
  onMove,
  onDuplicate,
  onDelete,
  onPageBreak,
  onAnswerSpaceChange,
}) {
  const type = questionType(q),
    isMultipleChoice = MC_TYPES.has(type),
    choices = q.options || [],
    table = paperTable(q.table),
    tableAnswers = tableAnswerValues(answer.answer),
    selectedChoice = choices.findIndex((option, choiceIndex) => {
      const letter = String.fromCharCode(65 + choiceIndex);
      return (
        answer.answer === option ||
        answer.answer === cleanChoice(option) ||
        answer.answer?.toUpperCase() === letter
      );
    });
  const [answerSpaceShortcutOpen, setAnswerSpaceShortcutOpen] = useState(false);
  const [applyAnswerSpaceToAll, setApplyAnswerSpaceToAll] = useState(false);
  const [tablePickerOpen, setTablePickerOpen] = useState(false);
  const [activeTableCell, setActiveTableCell] = useState(null);
  const hasAnswerLines = [
    "short_answer",
    "answer_space",
    "comprehension",
  ].includes(type);

  function setChoice(choiceIndex, value) {
    const next = [...choices];
    while (next.length <= choiceIndex) next.push("");
    const previous = next[choiceIndex];
    next[choiceIndex] = cleanChoice(value);
    const answerChanges =
      answer.answer === previous ||
      answer.answer === cleanChoice(previous) ||
      answer.answer?.toUpperCase() === String.fromCharCode(65 + choiceIndex)
        ? { answer: cleanChoice(value) }
        : null;
    onChoices(next, answerChanges);
  }

  function removeChoice(choiceIndex) {
    const removed = choices[choiceIndex],
      next = choices.filter((_, optionIndex) => optionIndex !== choiceIndex);
    const answerChanges =
      answer.answer === removed ||
      answer.answer === cleanChoice(removed) ||
      answer.answer?.toUpperCase() === String.fromCharCode(65 + choiceIndex)
        ? { answer: "" }
        : null;
    onChoices(next, answerChanges);
  }

  function setWord(wordIndex, value) {
    const next = [...choices];
    while (next.length <= wordIndex) next.push("");
    next[wordIndex] = value;
    onChoices(next, null);
  }

  function setTableCell(cellIndex, changes) {
    const row = Math.floor(cellIndex / table.columns),
      column = cellIndex % table.columns,
      key = tableCellKey(row, column),
      cell = table.cells[cellIndex],
      nextAnswers = { ...tableAnswers };
    let nextCell = { ...cell };
    if (changes.content !== undefined) {
      if (cell.blank) nextAnswers[key] = changes.content;
      else nextCell.content = changes.content;
    }
    if (changes.blank !== undefined && changes.blank !== cell.blank) {
      if (changes.blank) {
        nextAnswers[key] = cell.content;
        nextCell = { content: "", blank: true };
      } else {
        nextCell = { content: nextAnswers[key] || "", blank: false };
        delete nextAnswers[key];
      }
    }
    onTable(
      {
        ...table,
        cells: table.cells.map((current, index) =>
          index === cellIndex ? nextCell : current,
        ),
      },
      nextAnswers,
    );
  }

  return (
    <section className={`edit-question ${editing ? "is-editing" : ""}`}>
      <div className="question-card-toolbar">
        <span className="question-number">QUESTION {q.id}</span>
        <div className="question-card-actions">
          <button
            type="button"
            className="question-action"
            aria-label={`${editing ? "Finish editing" : "Edit"} question ${q.id}`}
            onClick={() => {
              if (editing) {
                setTablePickerOpen(false);
                setActiveTableCell(null);
              }
              onEdit();
            }}
          >
            {editing ? "Done" : "Edit"}
          </button>
          {canRegenerate && (
            <button
              type="button"
              className="question-action"
              aria-label={`Regenerate question ${q.id}`}
              onClick={onRegenerate}
            >
              Regenerate
            </button>
          )}
          {q.visual?.strategy === "generated_image" && (
            <button
              type="button"
              className="question-action"
              disabled={visualBusy}
              aria-label={`${q.visual.assetId ? "Regenerate" : "Generate"} image for question ${q.id}`}
              onClick={onGenerateImage}
            >
              {visualBusy
                ? "Creating image…"
                : q.visual.assetId
                  ? "Regenerate image"
                  : "Generate image"}
            </button>
          )}
          <details className="question-menu">
            <summary aria-label={`More actions for question ${q.id}`}>
              •••
            </summary>
            <div>
              <button
                type="button"
                aria-label={`Duplicate question ${q.id}`}
                onClick={onDuplicate}
              >
                Duplicate
              </button>
              <button
                type="button"
                aria-label={`Move question ${q.id} up`}
                disabled={index === 0}
                onClick={() => onMove(-1)}
              >
                Move up
              </button>
              <button
                type="button"
                aria-label={`Move question ${q.id} down`}
                disabled={index === pageQuestionCount - 1}
                onClick={() => onMove(1)}
              >
                Move down
              </button>
              <button
                type="button"
                className="danger-text"
                aria-label={`Delete question ${q.id}`}
                disabled={totalQuestions === 1}
                onClick={onDelete}
              >
                Delete
              </button>
            </div>
          </details>
        </div>
      </div>

      {!editing ? (
        <div className="question-paper-preview">
          <div className="question-heading">
            <strong>
              {q.id}. {q.text || "Untitled question"}
            </strong>
            {type === "mc_single_box" && (
              <span className="single-answer-box" aria-hidden="true" />
            )}
            <span>[{q.marks} marks]</span>
          </div>
          {type === "comprehension" && q.passage && (
            <div className="comprehension-box">{q.passage}</div>
          )}
          <QuestionVisual visual={q.visual} />
          <QuestionResponse
            question={q}
            answerSpaceShortcut={
              hasAnswerLines
                ? {
                    open: answerSpaceShortcutOpen,
                    onOpen: () => setAnswerSpaceShortcutOpen(true),
                    controls: (
                      <div
                        className="answer-space-shortcut-controls"
                        aria-label="Answer space shortcuts"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <NumberStepper
                          label="Answer lines"
                          value={q.space || 4}
                          min={1}
                          max={16}
                          onChange={(value) =>
                            onAnswerSpaceChange(
                              { space: value },
                              applyAnswerSpaceToAll,
                            )
                          }
                        />
                        <NumberStepper
                          label="Line spacing"
                          value={q.lineSpacing || 7}
                          min={4}
                          max={14}
                          unit="mm"
                          onChange={(value) =>
                            onAnswerSpaceChange(
                              { lineSpacing: value },
                              applyAnswerSpaceToAll,
                            )
                          }
                        />
                        <label className="apply-answer-space-toggle">
                          <input
                            type="checkbox"
                            checked={applyAnswerSpaceToAll}
                            onChange={(event) => {
                              const checked = event.target.checked;
                              setApplyAnswerSpaceToAll(checked);
                              if (checked)
                                onAnswerSpaceChange(
                                  {
                                    space: q.space || 4,
                                    lineSpacing: q.lineSpacing || 7,
                                  },
                                  true,
                                );
                            }}
                          />
                          Apply to all questions
                        </label>
                        <button
                          type="button"
                          className="answer-space-shortcut-close"
                          aria-label="Close answer space shortcuts"
                          onClick={() => setAnswerSpaceShortcutOpen(false)}
                        >
                          ×
                        </button>
                      </div>
                    ),
                  }
                : undefined
            }
          />
        </div>
      ) : (
        <div className="question-edit-panel">
          <label>
            Question
            <textarea
              aria-label={`Question ${q.id} text`}
              rows={3}
              value={q.text}
              onChange={(event) => onQuestion("text", event.target.value)}
              placeholder={
                type === "fill_blanks"
                  ? "Write the sentence and use ___ for every blank."
                  : undefined
              }
            />
          </label>
          <div className="question-edit-basics">
            <label>
              Question format
              <select
                aria-label={`Question format ${q.id}`}
                value={type}
                onChange={(event) => {
                  const nextType = event.target.value;
                  if (nextType === "table") setTablePickerOpen(true);
                  else {
                    setTablePickerOpen(false);
                    onType(nextType);
                  }
                }}
              >
                {QUESTION_TYPES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="marks-control">
              Marks
              <input
                aria-label={`Marks for question ${q.id}`}
                type="number"
                min={1}
                max={100}
                value={q.marks}
                onChange={(event) => onQuestion("marks", +event.target.value)}
              />
            </label>
          </div>

          {tablePickerOpen && (
            <div
              className="table-picker-popover"
              role="dialog"
              aria-label="Choose table size"
            >
              <div className="table-picker-popover-heading">
                <strong>Insert table</strong>
                <button
                  type="button"
                  aria-label="Close table size picker"
                  onClick={() => setTablePickerOpen(false)}
                >
                  ×
                </button>
              </div>
              <TableSizePicker
                rows={table.rows}
                columns={table.columns}
                onSelect={(rows, columns) => {
                  if (type === "table") {
                    const resized = resizePaperTable(table, rows, columns);
                    onTable(resized, tableAnswers);
                  } else onType("table", { rows, columns });
                  setTablePickerOpen(false);
                  setActiveTableCell(null);
                }}
              />
              <p className="muted small">
                Starts at 10 × 10. Move or drag along the right or bottom edge
                to expand toward 20 × 20.
              </p>
            </div>
          )}

          {type === "comprehension" && (
            <label>
              Comprehension passage
              <textarea
                aria-label={`Passage ${q.id}`}
                rows={8}
                value={q.passage || ""}
                onChange={(event) => onQuestion("passage", event.target.value)}
                placeholder="Paste or write the Chinese or English passage here…"
              />
            </label>
          )}

          {isMultipleChoice && (
            <fieldset className="choice-editor">
              <legend>
                Answer choices <span>Choose the correct answer</span>
              </legend>
              {(choices.length ? choices : ["", "", "", ""]).map(
                (option, choiceIndex) => {
                  const letter = String.fromCharCode(65 + choiceIndex),
                    checked = selectedChoice === choiceIndex;
                  return (
                    <div className="choice-editor-row" key={choiceIndex}>
                      <label className="correct-choice-control">
                        <input
                          type="radio"
                          name={`correct-${q.id}`}
                          aria-label={`Set option ${letter} as correct for question ${q.id}`}
                          checked={checked}
                          disabled={!cleanChoice(option)}
                          onChange={() =>
                            onKey({ answer: cleanChoice(option) })
                          }
                        />
                        <span>{letter}</span>
                      </label>
                      <input
                        aria-label={`Option ${letter} for question ${q.id}`}
                        value={cleanChoice(option)}
                        placeholder={`Option ${letter}`}
                        onChange={(event) =>
                          setChoice(choiceIndex, event.target.value)
                        }
                      />
                      <button
                        type="button"
                        className="icon-button remove-choice"
                        aria-label={`Remove option ${letter} from question ${q.id}`}
                        disabled={choices.length <= 2}
                        onClick={() => removeChoice(choiceIndex)}
                      >
                        ×
                      </button>
                    </div>
                  );
                },
              )}
              <button
                type="button"
                className="text-button add-choice"
                disabled={choices.length >= 8}
                onClick={() => onQuestion("options", [...choices, ""])}
              >
                ＋ Add option
              </button>
            </fieldset>
          )}

          {type === "fill_blanks" && (
            <fieldset className="word-box-editor">
              <legend>Editable word box</legend>
              <p className="muted small">
                Use <b>___</b> in the question for each blank. Words appear in
                this order unless you rearrange them here.
              </p>
              <div className="word-box-editor-grid">
                {(choices.length ? choices : [""]).map((word, wordIndex) => (
                  <div key={wordIndex}>
                    <input
                      aria-label={`Word ${wordIndex + 1} for question ${q.id}`}
                      value={word}
                      placeholder={`Word ${wordIndex + 1}`}
                      onChange={(event) =>
                        setWord(wordIndex, event.target.value)
                      }
                    />
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Remove word ${wordIndex + 1} from question ${q.id}`}
                      disabled={choices.length <= 1}
                      onClick={() =>
                        onChoices(
                          choices.filter((_, index) => index !== wordIndex),
                          null,
                        )
                      }
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
              <div className="word-box-actions">
                <button
                  type="button"
                  className="text-button"
                  disabled={choices.length >= 16}
                  onClick={() => onChoices([...choices, ""], null)}
                >
                  ＋ Add word
                </button>
                <label className="check compact-check">
                  <input
                    type="checkbox"
                    checked={Boolean(q.hideWordBox)}
                    onChange={(event) =>
                      onQuestion("hideWordBox", event.target.checked)
                    }
                  />
                  Hide word box from students
                </label>
              </div>
            </fieldset>
          )}

          {type === "ordering" && (
            <label>
              Items to order (one per line)
              <textarea
                aria-label={`Options ${q.id}`}
                value={(q.options || []).join("\n")}
                onChange={(event) =>
                  onQuestion(
                    "options",
                    event.target.value.split("\n").slice(0, 8),
                  )
                }
              />
            </label>
          )}
          {type === "matching" && (
            <div className="matching-editor-fields">
              <label>
                Left-side prompts (one per line)
                <textarea
                  aria-label={`Matching prompts ${q.id}`}
                  value={(q.items || []).join("\n")}
                  onChange={(event) =>
                    onQuestion(
                      "items",
                      event.target.value.split("\n").slice(0, 8),
                    )
                  }
                />
              </label>
              <label>
                Right-side choices (one per line)
                <textarea
                  aria-label={`Options ${q.id}`}
                  value={(q.options || []).join("\n")}
                  onChange={(event) =>
                    onQuestion(
                      "options",
                      event.target.value.split("\n").slice(0, 8),
                    )
                  }
                />
              </label>
            </div>
          )}

          {type === "table" && (
            <fieldset className="table-question-editor">
              <legend>Editable table</legend>
              <div className="table-editor-toolbar">
                <p className="muted small">
                  Click any cell to edit it or turn it into a student answer
                  cell.
                </p>
                <button
                  type="button"
                  className="secondary small"
                  onClick={() => setTablePickerOpen(true)}
                >
                  Resize · {table.columns} × {table.rows}
                </button>
              </div>
              <div className="paper-table-scroll table-direct-editor">
                <table
                  className={`paper-question-table ${table.columns > 8 ? "is-compact" : ""} ${table.columns > 14 ? "is-dense" : ""}`}
                >
                  <tbody>
                    {Array.from({ length: table.rows }, (_, row) => (
                      <tr key={row}>
                        {Array.from({ length: table.columns }, (_, column) => {
                          const cellIndex = row * table.columns + column,
                            cell = table.cells[cellIndex],
                            key = tableCellKey(row, column),
                            active = activeTableCell === key,
                            value = cell.blank
                              ? tableAnswers[key] || ""
                              : cell.content;
                          return (
                            <td
                              className={`${cell.blank ? "answer-cell" : ""} ${active ? "is-editing" : ""}`}
                              key={key}
                              onClick={() => setActiveTableCell(key)}
                            >
                              {active ? (
                                <div
                                  className="table-inline-cell-editor"
                                  onClick={(event) => event.stopPropagation()}
                                >
                                  <input
                                    autoFocus
                                    aria-label={`Table cell row ${row + 1} column ${column + 1}`}
                                    value={value}
                                    placeholder={
                                      cell.blank
                                        ? "Correct answer"
                                        : "Cell content"
                                    }
                                    onChange={(event) =>
                                      setTableCell(cellIndex, {
                                        content: event.target.value,
                                      })
                                    }
                                  />
                                  <label>
                                    <input
                                      type="checkbox"
                                      checked={cell.blank}
                                      onChange={(event) =>
                                        setTableCell(cellIndex, {
                                          blank: event.target.checked,
                                        })
                                      }
                                    />
                                    Student blank
                                  </label>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  className="table-cell-edit-button"
                                  aria-label={`Edit table cell row ${row + 1} column ${column + 1}`}
                                >
                                  <span>
                                    {value || (
                                      <i>
                                        {cell.blank
                                          ? "Add correct answer"
                                          : "Click to edit"}
                                      </i>
                                    )}
                                  </span>
                                  {cell.blank && <small>Student blank</small>}
                                </button>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="muted small table-answer-note">
                Answers in cells marked Student blank stay private and become
                the marking key.
              </p>
            </fieldset>
          )}

          {!isMultipleChoice && type !== "table" && (
            <label>
              {type === "fill_blanks"
                ? "Correct answers in blank order"
                : "Correct answer"}{" "}
              <span className="muted small">PRIVATE · CREATOR ONLY</span>
              <textarea
                aria-label={`Answer key ${q.id}`}
                rows={type === "short_answer" ? 2 : 4}
                value={answer.answer || ""}
                onChange={(event) => onKey({ answer: event.target.value })}
                placeholder={
                  type === "fill_blanks"
                    ? "Separate answers with |, for example: plant | sunlight"
                    : undefined
                }
              />
            </label>
          )}

          <details className="question-advanced">
            <summary>More Settings</summary>
            <div className="question-settings-grid">
              <label>
                Topic
                <input
                  value={q.topic}
                  onChange={(event) => onQuestion("topic", event.target.value)}
                />
              </label>
              {q.visual && q.visual.strategy !== "none" && (
                <fieldset className="figure-settings">
                  <legend>Figure</legend>
                  {["generated_image", "source_image"].includes(
                    q.visual.strategy,
                  ) && (
                    <div className="figure-asset-actions">
                      <label className="button secondary small">
                        {q.visual.assetId
                          ? "Replace with upload"
                          : "Upload image"}
                        <input
                          className="sr-only"
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          disabled={visualBusy}
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            if (file) onUploadImage(file);
                            event.target.value = "";
                          }}
                        />
                      </label>
                      {q.visual.assetId && (
                        <button
                          type="button"
                          className="text-button danger-text"
                          onClick={() =>
                            onQuestion("visual", {
                              ...q.visual,
                              assetId: undefined,
                              assetMime: undefined,
                              generatedAt: undefined,
                              status: "planned",
                            })
                          }
                        >
                          Remove image
                        </button>
                      )}
                    </div>
                  )}
                  <label>
                    Caption
                    <input
                      value={q.visual.caption || ""}
                      onChange={(event) =>
                        onQuestion("visual", {
                          ...q.visual,
                          caption: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label>
                    Accessible description
                    <input
                      value={q.visual.altText || ""}
                      onChange={(event) =>
                        onQuestion("visual", {
                          ...q.visual,
                          altText: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label className="figure-instructions-field">
                    Figure instructions
                    <textarea
                      rows={3}
                      value={q.visual.description || ""}
                      onChange={(event) =>
                        onQuestion("visual", {
                          ...q.visual,
                          description: event.target.value,
                        })
                      }
                    />
                  </label>
                  {q.visual.strategy === "deterministic" && (
                    <details className="figure-data-details">
                      <summary>Advanced figure data</summary>
                      <label>
                        Plot data and labels (JSON)
                        <textarea
                          rows={4}
                          spellCheck="false"
                          value={q.visual.renderData || "{}"}
                          onChange={(event) =>
                            onQuestion("visual", {
                              ...q.visual,
                              renderData: event.target.value,
                            })
                          }
                        />
                      </label>
                    </details>
                  )}
                </fieldset>
              )}
              {["short_answer", "answer_space", "comprehension"].includes(
                type,
              ) && (
                <>
                  <NumberStepper
                    label="Answer lines"
                    value={q.space || 4}
                    min={1}
                    max={16}
                    onChange={(value) => onQuestion("space", value)}
                  />
                  <NumberStepper
                    label="Line spacing"
                    value={q.lineSpacing || 7}
                    min={4}
                    max={14}
                    unit="mm"
                    onChange={(value) => onQuestion("lineSpacing", value)}
                  />
                </>
              )}
              <label className="page-break-setting">
                <input
                  type="checkbox"
                  checked={hasPageBreak}
                  onChange={(event) => onPageBreak(event.target.checked)}
                />
                <span>
                  Insert page break
                  <small>Start this question on a new page.</small>
                </span>
              </label>
            </div>
            <label>
              Accepted alternative answers (one per line, up to 20)
              <span className="muted small"> PRIVATE · CREATOR ONLY</span>
              <textarea
                aria-label={`Accepted alternatives ${q.id}`}
                value={(answer.alternatives || []).join("\n")}
                onChange={(event) =>
                  onKey({
                    alternatives: event.target.value.split("\n").slice(0, 20),
                  })
                }
              />
            </label>
            <label>
              Rubric / method marks
              <textarea
                aria-label={`Rubric ${q.id}`}
                value={answer.rubric || ""}
                onChange={(event) => onKey({ rubric: event.target.value })}
              />
            </label>
          </details>
        </div>
      )}
    </section>
  );
}

export function PaperEditor({
  content,
  format,
  setContent,
  answerKey,
  setAnswerKey,
  onRegenerate,
  onGenerateImage,
  onUploadImage,
}) {
  const [page, setPage] = useState(1),
    [zoom, setZoom] = useState(100),
    [history, setHistory] = useState([]),
    [future, setFuture] = useState([]),
    [editingQuestion, setEditingQuestion] = useState(null),
    [regenerating, setRegenerating] = useState(false),
    [regenerationSeconds, setRegenerationSeconds] = useState(0),
    [visualBusy, setVisualBusy] = useState(""),
    [regenerationError, setRegenerationError] = useState("");
  const pages = [...new Set(content.questions.map((q) => q.page))].sort(
    (a, b) => a - b,
  );
  const selectedPage = pages.includes(page) ? page : pages[0];
  useEffect(() => {
    const pageMap = new Map(pages.map((value, index) => [value, index + 1]));
    if (pages.every((value, index) => value === index + 1)) return;
    setContent({
      ...content,
      questions: content.questions.map((q) => ({
        ...q,
        page: pageMap.get(q.page) || 1,
      })),
    });
    setPage(pageMap.get(page) || 1);
  }, [content, page, pages, setContent]);
  useEffect(() => {
    if (!regenerating) {
      setRegenerationSeconds(0);
      return;
    }
    const started = Date.now();
    setRegenerationSeconds(0);
    const timer = window.setInterval(
      () => setRegenerationSeconds(Math.floor((Date.now() - started) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [regenerating]);
  function update(next, nextKey = answerKey) {
    setHistory((h) => [...h.slice(-49), { content, answerKey }]);
    setFuture([]);
    setContent(next);
    setAnswerKey(nextKey);
  }
  function updateKey(next) {
    update(content, next);
  }
  function keyEntry(qid, changes) {
    const current = answerKey.find((entry) => entry.questionId === qid) || {
      questionId: qid,
      answer: "",
      rubric: "",
      alternatives: [],
    };
    updateKey([
      ...answerKey.filter((entry) => entry.questionId !== qid),
      { ...current, ...changes, questionId: qid },
    ]);
  }
  function moveQuestion(q, direction) {
    const questions = [...content.questions],
      from = questions.findIndex((x) => x.id === q.id);
    let to = from + direction;
    while (to >= 0 && to < questions.length && questions[to].page !== q.page)
      to += direction;
    if (to < 0 || to >= questions.length) return;
    [questions[from], questions[to]] = [questions[to], questions[from]];
    update({ ...content, questions });
  }
  function movePage(direction) {
    const destination = pages[pages.indexOf(selectedPage) + direction];
    if (destination === undefined) return;
    update({
      ...content,
      questions: content.questions.map((q) => ({
        ...q,
        page:
          q.page === selectedPage
            ? destination
            : q.page === destination
              ? selectedPage
              : q.page,
      })),
    });
    setPage(destination);
  }
  function deletePage() {
    if (pages.length === 1) return;
    const remaining = content.questions.filter((q) => q.page !== selectedPage);
    const ids = new Set(remaining.map((q) => q.id));
    update(
      { ...content, questions: remaining },
      answerKey.filter((k) => ids.has(k.questionId)),
    );
  }
  function addPage() {
    const lastPage = Math.max(0, ...pages);
    if (lastPage >= 30) return;
    const qid = String(
      Math.max(0, ...content.questions.map((item) => Number(item.id) || 0)) + 1,
    );
    update(
      {
        ...content,
        questions: [
          ...content.questions,
          {
            id: qid,
            type: "short_answer",
            text: "",
            passage: "",
            marks: 2,
            page: lastPage + 1,
            space: 4,
            lineSpacing: 7,
            topic: "General",
            options: [],
            items: [],
          },
        ],
      },
      [
        ...answerKey,
        { questionId: qid, answer: "", rubric: "", alternatives: [] },
      ],
    );
    setPage(lastPage + 1);
    setEditingQuestion(qid);
  }
  function question(q, field, value) {
    update({
      ...content,
      questions: content.questions.map((x) =>
        x.id === q.id ? { ...x, [field]: value } : x,
      ),
    });
  }
  function updateAnswerSpace(q, changes, applyToAll) {
    const answerLineTypes = new Set([
      "short_answer",
      "answer_space",
      "comprehension",
    ]);
    update({
      ...content,
      questions: content.questions.map((item) =>
        item.id === q.id ||
        (applyToAll && answerLineTypes.has(questionType(item)))
          ? { ...item, ...changes }
          : item,
      ),
    });
  }
  function updateChoices(q, options, answerChanges) {
    const nextContent = {
      ...content,
      questions: content.questions.map((item) =>
        item.id === q.id ? { ...item, options } : item,
      ),
    };
    if (!answerChanges) return update(nextContent);
    const current = answerKey.find((entry) => entry.questionId === q.id) || {
      questionId: q.id,
      answer: "",
      rubric: "",
      alternatives: [],
    };
    update(nextContent, [
      ...answerKey.filter((entry) => entry.questionId !== q.id),
      { ...current, ...answerChanges, questionId: q.id },
    ]);
  }
  function updateTable(q, table, values) {
    const nextContent = {
        ...content,
        questions: content.questions.map((item) =>
          item.id === q.id ? { ...item, table } : item,
        ),
      },
      current = answerKey.find((entry) => entry.questionId === q.id) || {
        questionId: q.id,
        answer: "",
        rubric: "",
        alternatives: [],
      };
    update(nextContent, [
      ...answerKey.filter((entry) => entry.questionId !== q.id),
      { ...current, answer: tableAnswer(table, values), questionId: q.id },
    ]);
  }
  function changeQuestionType(q, type, tableSize) {
    const currentType = questionType(q),
      next = { ...q, type };
    if (MC_TYPES.has(type) && !MC_TYPES.has(currentType))
      next.options = q.options?.length >= 2 ? q.options : ["", "", "", ""];
    if (type === "matching") {
      next.items = q.items?.length >= 2 ? q.items : ["", ""];
      next.options = q.options?.length >= 2 ? q.options : ["", ""];
    }
    if (type === "ordering" && q.options?.length < 2) next.options = ["", ""];
    if (type === "fill_blanks") {
      next.options = q.options?.length ? q.options : [""];
      next.hideWordBox = Boolean(q.hideWordBox);
      if (!String(q.text || "").includes("___"))
        next.text = q.text ? `${q.text} ___` : "Complete the sentence: ___";
    }
    if (type === "table")
      next.table = resizePaperTable(
        q.table,
        tableSize?.rows || paperTable(q.table).rows,
        tableSize?.columns || paperTable(q.table).columns,
      );
    const nextContent = {
      ...content,
      questions: content.questions.map((item) =>
        item.id === q.id ? next : item,
      ),
    };
    if (type !== "table") return update(nextContent);
    const current = answerKey.find((entry) => entry.questionId === q.id) || {
      questionId: q.id,
      answer: "",
      rubric: "",
      alternatives: [],
    };
    update(nextContent, [
      ...answerKey.filter((entry) => entry.questionId !== q.id),
      {
        ...current,
        answer: tableAnswer(next.table),
        questionId: q.id,
      },
    ]);
  }
  function duplicateQuestion(q) {
    const qid = String(
        Math.max(...content.questions.map((item) => Number(item.id) || 0)) + 1,
      ),
      from = content.questions.findIndex((item) => item.id === q.id),
      questions = [...content.questions],
      sourceKey = answerKey.find((entry) => entry.questionId === q.id);
    questions.splice(from + 1, 0, { ...q, id: qid });
    update(
      { ...content, questions },
      sourceKey ? [...answerKey, { ...sourceKey, questionId: qid }] : answerKey,
    );
    setEditingQuestion(qid);
  }
  function togglePageBreak(q, enabled) {
    const from = content.questions.findIndex((item) => item.id === q.id),
      previousPage = content.questions[from - 1]?.page,
      isFirstOnPage = from === 0 || previousPage !== q.page;
    if (enabled && !isFirstOnPage) {
      update({
        ...content,
        questions: content.questions.map((item, index) => ({
          ...item,
          page: index >= from ? item.page + 1 : item.page,
        })),
      });
      setPage(q.page + 1);
    } else if (!enabled && isFirstOnPage && from > 0) {
      const removedPage = q.page;
      update({
        ...content,
        questions: content.questions.map((item, index) => ({
          ...item,
          page:
            index >= from
              ? item.page === removedPage
                ? previousPage
                : item.page - 1
              : item.page,
        })),
      });
      setPage(previousPage);
    }
  }
  async function regenerate(ids) {
    setRegenerating(true);
    setRegenerationError("");
    try {
      const next = await onRegenerate(ids);
      update(next, next.answerKey);
    } catch (e) {
      setRegenerationError(e.message);
    } finally {
      setRegenerating(false);
    }
  }
  async function generateVisual(q) {
    setVisualBusy(q.id);
    setRegenerationError("");
    try {
      question(q, "visual", await onGenerateImage(q));
    } catch (e) {
      setRegenerationError(e.message);
    } finally {
      setVisualBusy("");
    }
  }
  async function uploadVisual(q, file) {
    setVisualBusy(q.id);
    setRegenerationError("");
    try {
      question(q, "visual", await onUploadImage(q, file));
    } catch (e) {
      setRegenerationError(e.message);
    } finally {
      setVisualBusy("");
    }
  }
  return (
    <>
      <ErrorBox error={regenerationError} />
      {regenerating && (
        <GenerationProgress
          compact
          title="Regenerating selected questions"
          seconds={regenerationSeconds}
        />
      )}
      <fieldset
        className="editor editor-fieldset"
        disabled={regenerating || Boolean(visualBusy)}
      >
        <aside className="page-rail">
          {pages.map((p) => (
            <button
              key={p}
              onClick={() => setPage(p)}
              className={"page-thumb " + (selectedPage === p ? "selected" : "")}
            >
              ▤<small>Page {p}</small>
            </button>
          ))}
          <button
            type="button"
            className="secondary small page-rail-add"
            disabled={pages.length >= 30}
            onClick={addPage}
          >
            ＋ Add page
          </button>
          <button
            className="secondary small"
            disabled={pages.indexOf(selectedPage) === 0}
            onClick={() => movePage(-1)}
          >
            Move page earlier
          </button>
          <button
            className="secondary small"
            disabled={pages.indexOf(selectedPage) === pages.length - 1}
            onClick={() => movePage(1)}
          >
            Move page later
          </button>
          <button
            className="secondary small"
            disabled={pages.length === 1}
            onClick={deletePage}
          >
            Delete page
          </button>
          <button
            className="secondary small"
            disabled={!history.length}
            onClick={() => {
              const previous = history.at(-1);
              setFuture((f) => [...f, { content, answerKey }]);
              setContent(previous.content);
              setAnswerKey(previous.answerKey);
              setHistory((h) => h.slice(0, -1));
            }}
          >
            ↶ Undo
          </button>
          <button
            className="secondary small"
            disabled={!future.length}
            onClick={() => {
              const next = future.at(-1);
              setHistory((h) => [...h, { content, answerKey }]);
              setContent(next.content);
              setAnswerKey(next.answerKey);
              setFuture((f) => f.slice(0, -1));
            }}
          >
            ↷ Redo
          </button>
        </aside>
        <div>
          <div className="preview-toolbar">
            <Badge>EDITABLE PREVIEW</Badge>
            {onRegenerate && (
              <button
                className="secondary small"
                onClick={() =>
                  regenerate(
                    content.questions
                      .filter((q) => q.page === selectedPage)
                      .map((q) => q.id),
                  )
                }
              >
                Regenerate page
              </button>
            )}
            <label>
              Zoom
              <select value={zoom} onChange={(e) => setZoom(+e.target.value)}>
                {[75, 90, 100, 110].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <span>
              Page {selectedPage} · {pages.length} pages
            </span>
          </div>
          <div className="editor-page-scroll">
            <article
              className="exam-paper"
              style={{
                zoom: zoom / 100,
                ...(format
                  ? {
                      fontFamily:
                        format.font === "Times New Roman"
                          ? '"Times New Roman", Times, serif'
                          : format.font === "Arial"
                            ? "Arial, Helvetica, sans-serif"
                            : "Georgia, serif",
                      fontSize: `${format.fontSize}pt`,
                    }
                  : {}),
              }}
            >
              <div className="exam-brand">
                REVISION CLUB <span>PRACTICE PAPER</span>
              </div>
              <label>
                Paper instructions
                <textarea
                  value={content.instructions}
                  onChange={(e) =>
                    update({ ...content, instructions: e.target.value })
                  }
                />
              </label>
              {content.questions
                .filter((q) => q.page === selectedPage)
                .map((q, index, pageQuestions) => {
                  const answer = answerKey.find(
                      (entry) => entry.questionId === q.id,
                    ) || {
                      questionId: q.id,
                      answer: "",
                      rubric: "",
                      alternatives: [],
                    },
                    globalIndex = content.questions.findIndex(
                      (item) => item.id === q.id,
                    ),
                    previous = content.questions[globalIndex - 1],
                    hasPageBreak = globalIndex > 0 && previous?.page !== q.page;
                  return (
                    <QuestionEditorCard
                      key={q.id}
                      question={q}
                      index={index}
                      pageQuestionCount={pageQuestions.length}
                      totalQuestions={content.questions.length}
                      answer={answer}
                      editing={editingQuestion === q.id}
                      canRegenerate={Boolean(onRegenerate)}
                      visualBusy={visualBusy === q.id}
                      hasPageBreak={hasPageBreak}
                      onEdit={() =>
                        setEditingQuestion((current) =>
                          current === q.id ? null : q.id,
                        )
                      }
                      onRegenerate={() => regenerate([q.id])}
                      onGenerateImage={() => generateVisual(q)}
                      onUploadImage={(file) => uploadVisual(q, file)}
                      onQuestion={(field, value) => question(q, field, value)}
                      onChoices={(options, answerChanges) =>
                        updateChoices(q, options, answerChanges)
                      }
                      onTable={(table, values) => updateTable(q, table, values)}
                      onType={(type, tableSize) =>
                        changeQuestionType(q, type, tableSize)
                      }
                      onKey={(changes) => keyEntry(q.id, changes)}
                      onMove={(direction) => moveQuestion(q, direction)}
                      onDuplicate={() => duplicateQuestion(q)}
                      onDelete={() => {
                        update(
                          {
                            ...content,
                            questions: content.questions.filter(
                              (item) => item.id !== q.id,
                            ),
                          },
                          answerKey.filter(
                            (entry) => entry.questionId !== q.id,
                          ),
                        );
                        setEditingQuestion(null);
                      }}
                      onPageBreak={(enabled) => togglePageBreak(q, enabled)}
                      onAnswerSpaceChange={(changes, applyToAll) =>
                        updateAnswerSpace(q, changes, applyToAll)
                      }
                    />
                  );
                })}
              <button
                className="secondary"
                onClick={() => {
                  const qid = String(
                    Math.max(
                      ...content.questions.map((x) => Number(x.id) || 0),
                    ) + 1,
                  );
                  update(
                    {
                      ...content,
                      questions: [
                        ...content.questions,
                        {
                          id: qid,
                          type: "short_answer",
                          text: "",
                          passage: "",
                          marks: 2,
                          page: selectedPage,
                          space: 4,
                          lineSpacing: 7,
                          topic: "General",
                          options: [],
                          items: [],
                        },
                      ],
                    },
                    [
                      ...answerKey,
                      {
                        questionId: qid,
                        answer: "",
                        rubric: "",
                        alternatives: [],
                      },
                    ],
                  );
                  setEditingQuestion(qid);
                }}
              >
                ＋ Add question
              </button>
            </article>
          </div>
        </div>
      </fieldset>
    </>
  );
}

function parsedAnswer(value, fallback) {
  try {
    const parsed = JSON.parse(value || "");
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function readableAnswer(value) {
  const parsed = parsedAnswer(value, null);
  if (Array.isArray(parsed)) return parsed.filter(Boolean).join(" → ");
  if (parsed)
    return Object.entries(parsed)
      .filter(([, answer]) => answer)
      .map(([prompt, answer]) => `${prompt} → ${answer}`)
      .join("; ");
  return value || "(No answer)";
}

function safeFileName(value) {
  return String(value || "practice-paper")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90);
}

function escapeExportText(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function blobDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () =>
      reject(new Error("A paper image could not be read."));
    reader.readAsDataURL(blob);
  });
}

async function waitForPaperImages(pages) {
  const images = pages.flatMap((page) => [
    ...page.querySelectorAll("img.question-generated-image"),
  ]);
  await Promise.all(
    images.map(async (image) => {
      if (!image.complete)
        await new Promise((resolve, reject) => {
          image.addEventListener("load", resolve, { once: true });
          image.addEventListener(
            "error",
            () => reject(new Error("A question image could not be loaded.")),
            { once: true },
          );
        });
      if (!image.naturalWidth)
        throw new Error("A question image could not be loaded.");
      if (image.decode) await image.decode();
    }),
  );
}

async function exportWordPaper(title) {
  const pages = [...document.querySelectorAll("article.exam-paper")];
  if (!pages.length) throw new Error("The paper preview is not ready yet.");
  const exportPages = pages.map((page) => page.cloneNode(true));
  const images = exportPages.flatMap((page) => [
    ...page.querySelectorAll("img.question-generated-image"),
  ]);
  await Promise.all(
    images.map(async (image) => {
      const response = await fetch(image.src, { credentials: "same-origin" });
      if (!response.ok)
        throw new Error("A question image could not be exported.");
      image.src = await blobDataUrl(await response.blob());
    }),
  );
  const styles = `
    @page { size: A4; margin: 15mm; }
    body { color:#202d27; font-family:Georgia,'Times New Roman',serif; font-size:10.5pt; }
    .exam-paper { page-break-after:always; min-height:250mm; }
    .exam-paper:last-child { page-break-after:auto; }
    .exam-brand,.exam-meta,.question-heading { display:flex; justify-content:space-between; gap:14px; }
    .exam-brand { border-bottom:2px solid #334c3e; padding-bottom:10px; margin-bottom:20px; font-family:Arial,sans-serif; font-size:8pt; letter-spacing:1px; }
    h2 { text-align:center; font-weight:400; }
    .exam-meta,.exam-instructions { border-bottom:1px solid #bbb; padding-bottom:10px; }
    .exam-question { padding:14px 0; page-break-inside:avoid; }
    .question-heading strong { flex:1; font-weight:400; white-space:pre-wrap; }
    .mc-option { display:flex; justify-content:space-between; border:1px solid #bbb; padding:6px 8px; margin:5px 0; }
    .mc_single_box .mc-option { border:0; }
    .choice-box,.choice-circle { display:inline-block; width:18px; height:18px; border:1px solid #263c30; }
    .choice-circle { border-radius:50%; }
    .answer-lines div,.short-answer-line,.fill-blank-fields i { display:block; min-height:7mm; border-bottom:1px solid #000; }
    .blank-answer-space,.comprehension-box { min-height:35mm; border:1px solid #777; padding:10px; }
    .fill-word-box,.ordering-bank,.matching-bank { border:1px solid #777; padding:8px; margin:10px 0; }
    .fill-word-box span,.ordering-bank span { display:inline-block; margin:3px 10px; }
    .fill-blank-fields div { display:flex; gap:8px; align-items:end; margin:6px 0; }
    .fill-blank-fields i { flex:1; }
    .paper-question-table { width:100%; border-collapse:collapse; table-layout:fixed; margin:10px 0; }
    .paper-question-table td { min-width:18mm; min-height:9mm; border:1px solid #555; padding:7px; text-align:left; vertical-align:middle; overflow-wrap:anywhere; }
    .paper-question-table .answer-cell { background:#fff; }
    .table-answer-line { display:block; min-height:6mm; border-bottom:1px solid #000; }
    .question-visual { width:145mm; max-width:100%; margin:12px auto; page-break-inside:avoid; text-align:center; }
    .question-visual svg { display:block; width:100%; height:auto; }
    .question-generated-image { display:block; width:auto; max-width:100%; max-height:120mm; margin:0 auto; object-fit:contain; }
    .question-visual figcaption { margin-top:4px; color:#536158; font:8pt Arial,sans-serif; }
    .figure-title { font-family:Arial,sans-serif; font-weight:700; }
    .exam-footer { display:flex; justify-content:space-between; margin-top:20px; font-size:8pt; }
  `;
  const documentHtml = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeExportText(title)}</title><style>${styles}</style></head><body>${exportPages
    .map((page) => page.outerHTML)
    .join("")}</body></html>`;
  const blob = new Blob(["\ufeff", documentHtml], {
      type: "application/msword;charset=utf-8",
    }),
    url = URL.createObjectURL(blob),
    link = document.createElement("a");
  link.href = url;
  link.download = `${safeFileName(title)}.doc`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportPdfPaper(title, setMessage) {
  const pages = [...document.querySelectorAll("article.exam-paper")];
  if (!pages.length) throw new Error("The paper preview is not ready yet.");
  setMessage("Preparing your PDF…");
  await waitForPaperImages(pages);
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([
      import("html2canvas"),
      import("jspdf"),
    ]),
    pdf = new jsPDF({ unit: "mm", format: "a4", compress: true });
  for (let index = 0; index < pages.length; index++) {
    if (index) pdf.addPage("a4", "portrait");
    const canvas = await html2canvas(pages[index], {
        backgroundColor: "#ffffff",
        logging: false,
        scale: 2,
        useCORS: true,
        windowWidth: Math.max(900, document.documentElement.clientWidth),
      }),
      availableWidth = 186,
      availableHeight = 273,
      naturalHeight = (canvas.height / canvas.width) * availableWidth,
      scale = Math.min(1, availableHeight / naturalHeight),
      width = availableWidth * scale,
      height = naturalHeight * scale;
    pdf.addImage(
      canvas.toDataURL("image/jpeg", 0.94),
      "JPEG",
      (210 - width) / 2,
      12,
      width,
      height,
      undefined,
      "FAST",
    );
  }
  pdf.save(`${safeFileName(title)}.pdf`);
  setMessage("PDF downloaded.");
}

function openPrintDialog(setMessage) {
  setMessage("Print view prepared at true A4 scale.");
  document.documentElement.dataset.paperOutput = "print";
  const clear = () => {
    delete document.documentElement.dataset.paperOutput;
    window.removeEventListener("afterprint", clear);
  };
  window.addEventListener("afterprint", clear);
  window.setTimeout(() => window.print(), 50);
}

function QuestionResponse({
  question,
  value = "",
  onChange,
  answerSpaceShortcut,
}) {
  const type = questionType(question),
    rawOptions = question.options || [],
    options = MC_TYPES.has(type) ? rawOptions.map(cleanChoice) : rawOptions,
    editable = Boolean(onChange);
  const answerSpaceSurface = (children, className = "answer-lines") => (
    <div
      className={`${className} ${answerSpaceShortcut?.open ? "is-shortcut-open" : ""}`}
      style={
        className === "answer-lines"
          ? { "--answer-line-spacing": `${question.lineSpacing || 7}mm` }
          : undefined
      }
      onClick={answerSpaceShortcut?.onOpen}
      role={answerSpaceShortcut ? "button" : undefined}
      tabIndex={answerSpaceShortcut ? 0 : undefined}
      onKeyDown={
        answerSpaceShortcut
          ? (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                answerSpaceShortcut.onOpen();
              }
            }
          : undefined
      }
      aria-label={answerSpaceShortcut ? "Edit answer space" : undefined}
    >
      {answerSpaceShortcut?.open && answerSpaceShortcut.controls}
      {children}
    </div>
  );
  if (type === "mc_box" || type === "mc_single_box" || type === "mc_circle")
    return (
      <div className={`mc-options ${type}`}>
        {options.map((option, index) => {
          const letter = String.fromCharCode(65 + index),
            selected =
              value === option ||
              value === rawOptions[index] ||
              value === letter;
          const content = (
            <>
              {type === "mc_circle" && (
                <span
                  className={`choice-circle ${selected ? "selected" : ""}`}
                />
              )}
              {type !== "mc_single_box" && (
                <span className="choice-copy">
                  <b>{letter}.</b> {option}
                </span>
              )}
              {type === "mc_single_box" && (
                <span className="choice-copy">
                  <b>{letter}.</b> {option}
                </span>
              )}
              {type === "mc_box" && (
                <span className={`choice-box ${selected ? "selected" : ""}`}>
                  {selected ? letter : ""}
                </span>
              )}
            </>
          );
          return editable ? (
            <button
              type="button"
              className="mc-option"
              aria-pressed={selected}
              key={index}
              onClick={() => onChange(rawOptions[index])}
            >
              {content}
            </button>
          ) : (
            <div className="mc-option" key={index}>
              {content}
            </div>
          );
        })}
      </div>
    );
  if (type === "fill_blanks") {
    const count = blankCount(question.text),
      answers = fillBlankAnswers(value, count),
      updateBlank = (index, answer) => {
        const next = [...answers];
        next[index] = answer;
        onChange(next.join(" | "));
      },
      chooseWord = (word) => {
        const empty = answers.findIndex((answer) => !answer);
        if (empty >= 0) updateBlank(empty, word);
      };
    return (
      <div className="fill-blanks-response">
        {!question.hideWordBox && (
          <div className="fill-word-box" aria-label="Word box">
            {(question.options || []).map((word, index) =>
              editable ? (
                <button
                  type="button"
                  key={`${word}-${index}`}
                  onClick={() => chooseWord(word)}
                >
                  {word}
                </button>
              ) : (
                <span key={`${word}-${index}`}>{word}</span>
              ),
            )}
          </div>
        )}
        <div className="fill-blank-fields">
          {answers.map((answer, index) =>
            editable ? (
              <label key={index}>
                <span>Blank {index + 1}</span>
                <input
                  aria-label={`Blank ${index + 1} for question ${question.id}`}
                  value={answer}
                  onChange={(event) => updateBlank(index, event.target.value)}
                />
              </label>
            ) : (
              <div key={index}>
                <span>{index + 1}</span>
                <i />
              </div>
            ),
          )}
        </div>
      </div>
    );
  }
  if (type === "table") {
    const table = paperTable(question.table),
      responses = parsedAnswer(value, {}),
      updateCell = (row, column, answer) => {
        const changedKey = tableCellKey(row, column),
          next = {};
        table.cells.forEach((cell, index) => {
          if (!cell.blank) return;
          const key = tableCellKey(
            Math.floor(index / table.columns),
            index % table.columns,
          );
          next[key] = key === changedKey ? answer : responses[key] || "";
        });
        onChange(JSON.stringify(next));
      };
    return (
      <div className="paper-table-scroll">
        <table
          className={`paper-question-table ${table.columns > 8 ? "is-compact" : ""} ${table.columns > 14 ? "is-dense" : ""}`}
        >
          <tbody>
            {Array.from({ length: table.rows }, (_, row) => (
              <tr key={row}>
                {Array.from({ length: table.columns }, (_, column) => {
                  const cell = table.cells[row * table.columns + column],
                    key = tableCellKey(row, column);
                  return (
                    <td className={cell.blank ? "answer-cell" : ""} key={key}>
                      {cell.blank ? (
                        editable ? (
                          <input
                            aria-label={`Answer for table row ${row + 1} column ${column + 1}`}
                            value={responses[key] || ""}
                            onChange={(event) =>
                              updateCell(row, column, event.target.value)
                            }
                          />
                        ) : (
                          <span
                            className="table-answer-line"
                            aria-hidden="true"
                          />
                        )
                      ) : (
                        cell.content
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (type === "answer_space")
    return editable ? (
      <textarea
        className="blank-answer-space"
        aria-label={"Answer to question " + question.id}
        rows={Math.max(1, Number(question.space || 4))}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Write your answer and working here…"
      />
    ) : (
      answerSpaceSurface(
        <div
          className="blank-answer-space print-space"
          style={{
            minHeight: `${Math.max(1, Number(question.space || 4)) * (question.lineSpacing || 7)}mm`,
          }}
        />,
        "answer-space-shortcut-target",
      )
    );
  if (type === "ordering") {
    const ordered = parsedAnswer(value, []);
    return (
      <div className="ordering-response">
        {options.map((_, index) =>
          editable ? (
            <label key={index}>
              <span>{index + 1}</span>
              <select
                aria-label={`Position ${index + 1} for question ${question.id}`}
                value={ordered[index] || ""}
                onChange={(event) => {
                  const next = [...ordered];
                  next[index] = event.target.value;
                  onChange(JSON.stringify(next));
                }}
              >
                <option value="">Choose an item</option>
                {options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="ordering-line" key={index}>
              <span>{index + 1}</span>
              <i />
            </div>
          ),
        )}
        <div className="ordering-bank">
          {options.map((option) => (
            <span key={option}>{option}</span>
          ))}
        </div>
      </div>
    );
  }
  if (type === "matching") {
    const matches = parsedAnswer(value, {}),
      prompts = question.items || [];
    return (
      <div className="matching-response">
        <div className="matching-list">
          {prompts.map((prompt, index) => (
            <div className="matching-row" key={index}>
              <span>
                {index + 1}. {prompt}
              </span>
              {editable ? (
                <select
                  aria-label={`Match for ${prompt}`}
                  value={matches[prompt] || ""}
                  onChange={(event) =>
                    onChange(
                      JSON.stringify({
                        ...matches,
                        [prompt]: event.target.value,
                      }),
                    )
                  }
                >
                  <option value="">Choose a match</option>
                  {options.map((option, optionIndex) => (
                    <option key={option} value={option}>
                      {String.fromCharCode(65 + optionIndex)}. {option}
                    </option>
                  ))}
                </select>
              ) : (
                <i />
              )}
            </div>
          ))}
        </div>
        <div className="matching-bank">
          {options.map((option, index) => (
            <div key={option}>
              <b>{String.fromCharCode(65 + index)}.</b> {option}
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (editable)
    return type === "short_answer" && Number(question.space || 1) === 1 ? (
      <input
        className="short-answer-input"
        aria-label={"Answer to question " + question.id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Short answer"
      />
    ) : (
      <textarea
        aria-label={"Answer to question " + question.id}
        rows={question.space}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Write your answer here…"
      />
    );
  if (type === "short_answer" && Number(question.space || 1) === 1)
    return answerSpaceSurface(
      <div className="short-answer-line" />,
      "answer-space-shortcut-target",
    );
  return answerSpaceSurface(
    <>
      <div className="answer-lines-content">
        {Array.from({ length: question.space || 4 }, (_, index) => (
          <div key={index} />
        ))}
      </div>
    </>,
  );
}

export function ExamPaper({
  title,
  content,
  page,
  answers,
  onAnswer,
  items,
  highlight,
}) {
  const pages = page
    ? [page]
    : [...new Set(content.questions.map((q) => q.page))].sort((a, b) => a - b);
  return (
    <>
      {pages.map((p) => (
        <article key={p} className="exam-paper">
          <div className="exam-brand">
            REVISION CLUB <span>PRACTICE PAPER</span>
          </div>
          <h2>{title}</h2>
          <div className="exam-meta">
            <span>{content.duration || 30} minutes</span>
            <span>
              {content.questions.reduce((n, q) => n + q.marks, 0)} marks
            </span>
          </div>
          <p className="exam-instructions">{content.instructions}</p>
          {content.questions
            .filter((q) => q.page === p)
            .map((q) => {
              const item = items?.find((i) => i.question_id === q.id);
              const answerValue = item?.answer || answers?.[q.id] || "";
              const answerIndex = (q.options || []).findIndex(
                (option) =>
                  option === answerValue || cleanChoice(option) === answerValue,
              );
              const answerLetter = /^[A-Z]$/.test(answerValue)
                ? answerValue
                : answerIndex >= 0
                  ? String.fromCharCode(65 + answerIndex)
                  : "";
              return (
                <section
                  id={"question-" + q.id}
                  key={q.id}
                  className={
                    "exam-question " + (highlight === q.id ? "highlighted" : "")
                  }
                >
                  <div className="question-heading">
                    <strong>
                      {q.id}. {q.text}
                    </strong>
                    {questionType(q) === "mc_single_box" && (
                      <span
                        className="single-answer-box"
                        aria-label={`Answer box for question ${q.id}`}
                      >
                        {answerLetter}
                      </span>
                    )}
                    <span>[{q.marks} marks]</span>
                  </div>
                  {questionType(q) === "comprehension" && q.passage && (
                    <div className="comprehension-box">{q.passage}</div>
                  )}
                  <QuestionVisual visual={q.visual} />
                  {item ? (
                    <div className="marked-answer">
                      <p>{readableAnswer(item.answer)}</p>
                      <Badge>
                        {item.awarded} / {item.maximum}
                      </Badge>
                    </div>
                  ) : (
                    <QuestionResponse
                      question={q}
                      value={answers?.[q.id] || ""}
                      onChange={
                        onAnswer ? (value) => onAnswer(q.id, value) : null
                      }
                    />
                  )}
                </section>
              );
            })}
          <footer className="exam-footer">
            <span>Revision Club · {title}</span>
            <span>{p}</span>
          </footer>
        </article>
      ))}
    </>
  );
}
export function PaperDetail({ id }) {
  const router = useRouter(),
    { data, error, reload } = useData("papers/" + id),
    { data: dashboard } = useData("dashboard"),
    { data: groups } = useData("groups"),
    [version, setVersion] = useState(""),
    [edit, setEdit] = useState(false),
    [content, setContent] = useState(null),
    [key, setKey] = useState([]),
    [versionKeySource, setVersionKeySource] = useState(
      "Human-provided marking scheme",
    ),
    [message, setMessage] = useState(""),
    [err, setErr] = useState(""),
    [page, setPage] = useState(1);
  if (!data)
    return (
      <>
        <Loading error={error} />
      </>
    );
  const v = data.versions.find((v) => v.id === version) || data.versions[0],
    owner = data.owner_id === dashboard?.user.id;
  async function action(fn) {
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr(e.message);
    }
  }
  return (
    <>
      <Heading
        eyebrow="TEST PAPERS / MY PAPER"
        title={data.title}
        description={`${data.subject} · Version ${v.number} · ${data.state}`}
      >
        <button
          className="secondary"
          onClick={() =>
            action(async () => exportPdfPaper(data.title, setMessage))
          }
        >
          ↓ Save PDF
        </button>
        <button
          className="secondary"
          onClick={() =>
            action(async () => {
              await exportWordPaper(data.title);
              setMessage("Word document downloaded.");
            })
          }
        >
          ↓ Export Word
        </button>
        <button
          className="secondary"
          onClick={() => openPrintDialog(setMessage)}
        >
          Print
        </button>
        <button
          onClick={() =>
            action(async () => {
              const a = await api("attempts", { versionId: v.id });
              router.push("/attempts/" + a.id);
            })
          }
        >
          Attempt paper →
        </button>
      </Heading>
      <ErrorBox error={err} />
      {message && (
        <div role="status" className="notice">
          {message}
        </div>
      )}
      <div className="toolbar">
        <select
          aria-label="Paper version"
          value={v.id}
          onChange={(e) => {
            setVersion(e.target.value);
            setEdit(false);
            setPage(1);
          }}
        >
          {data.versions.map((x) => (
            <option value={x.id} key={x.id}>
              Version {x.number}
            </option>
          ))}
        </select>
        <button
          className="secondary"
          onClick={() =>
            action(async () => {
              const url = window.location.href;
              if (navigator.share)
                await navigator.share({ title: data.title, url });
              else await navigator.clipboard.writeText(url);
              setMessage(
                "Link shared. Private papers remain restricted to authorized members.",
              );
            })
          }
        >
          Share / Copy link ↗
        </button>
        {owner && (
          <>
            <button
              className="secondary"
              onClick={() =>
                action(async () => {
                  if (edit) {
                    setEdit(false);
                    return;
                  }
                  const draft = await api("version-draft/" + v.id);
                  setContent(draft?.content || v.content);
                  setKey(draft?.answerKey || v.key?.content || []);
                  setVersionKeySource(
                    draft?.keySource ||
                      v.key?.source ||
                      "Human-provided marking scheme",
                  );
                  setMessage(
                    draft
                      ? "Your saved version edit has been restored."
                      : "Save an edit draft before leaving to keep your changes.",
                  );
                  setEdit(true);
                })
              }
            >
              {edit ? "Close editor" : "Edit new version"}
            </button>
            <button
              className="secondary"
              onClick={() =>
                action(async () => {
                  const r = await api("action", {
                    action: "duplicate",
                    paperId: id,
                  });
                  router.push("/papers/" + r.paperId);
                })
              }
            >
              Duplicate
            </button>
            <button
              className="secondary"
              onClick={() =>
                action(async () => {
                  if (
                    !data.public &&
                    !window.confirm(
                      "Publish this paper to Community Papers? Its questions will be visible to all signed-in students.",
                    )
                  )
                    return;
                  await api("action", {
                    action: "publish",
                    paperId: id,
                    public: !data.public,
                  });
                  reload();
                })
              }
            >
              {data.public ? "Unpublish" : "Publish to community"}
            </button>
          </>
        )}
      </div>
      {edit ? (
        <>
          <PaperEditor
            content={content}
            setContent={setContent}
            answerKey={key}
            setAnswerKey={setKey}
            onGenerateImage={(question) =>
              api("generate-image", {
                subject: data.subject,
                questionId: question.id,
                questionText: question.text,
                visual: question.visual,
              })
            }
            onUploadImage={async (question, file) => {
              const uploaded = await uploadClubFile(file, "Question Figure");
              return {
                ...question.visual,
                assetId: uploaded.id,
                assetMime: file.type,
                status: "ready",
              };
            }}
            onRegenerate={async (questionIds) => {
              const next = await api("version-regenerate/" + v.id, {
                content,
                answerKey: key,
                questionIds,
              });
              setVersionKeySource("AI-generated marking scheme");
              setMessage(
                "Regenerated questions saved as a private version edit. Review before saving a new version.",
              );
              return next;
            }}
          />
          <button
            className="secondary"
            onClick={() =>
              action(async () => {
                await api("version-draft/" + v.id, {
                  content,
                  answerKey: key,
                  keySource: versionKeySource,
                });
                setMessage("Version edit draft saved.");
              })
            }
          >
            Save edit draft
          </button>
          <button
            onClick={() =>
              action(async () => {
                const saved = await api("papers", {
                  paperId: id,
                  sourceVersionId: v.id,
                  title: data.title,
                  subject: data.subject,
                  content,
                  answerKey: key.length ? key : null,
                  keySource: versionKeySource,
                });
                setVersion(saved.versionId);
                setMessage(
                  "New version saved. Earlier versions remain unchanged.",
                );
                setEdit(false);
                reload();
              })
            }
          >
            Save new version →
          </button>
        </>
      ) : (
        <div className="paper-detail-layout">
          <div>
            <ExamPaper title={data.title} content={v.content} />
          </div>
          <aside className="stack no-print">
            <section className="card">
              <div className="eyebrow">READY WHEN YOU ARE</div>
              <h2>A paper, with purpose.</h2>
              <p className="muted">
                {v.content.questions.length} questions
                <br />
                {v.content.questions.reduce((n, q) => n + q.marks, 0)} marks
                <br />
                {v.hasKey
                  ? "Marking scheme ready"
                  : "Answer key required before attempting"}
              </p>
              <p className="small muted">
                Save an A4 PDF, download an editable Word document, or print at
                true A4 scale using the separate actions above.
              </p>
            </section>
            {owner && (
              <section className="card">
                <h3>Assign to a study group</h3>
                <ActionForm
                  onSubmit={async (b) => {
                    await api("action", {
                      action: "assign",
                      groupId: b.groupId,
                      versionId: v.id,
                      dueAt: b.dueAt || null,
                    });
                    setMessage("Assignment posted to your group.");
                  }}
                >
                  <label>
                    Study group
                    <select name="groupId" required>
                      <option value="">Choose a group</option>
                      {groups?.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Due date (optional)
                    <input type="datetime-local" name="dueAt" />
                  </label>
                  <button className="full secondary">Assign paper →</button>
                </ActionForm>
              </section>
            )}
            {owner && v.key && (
              <details className="card">
                <summary>Private marking scheme</summary>
                {v.key.content.map((k) => (
                  <div key={k.questionId}>
                    <b>Question {k.questionId}</b>
                    <p>{k.answer}</p>
                    <p className="muted">{k.rubric}</p>
                  </div>
                ))}
              </details>
            )}
            {Boolean(data.public) && !owner && (
              <section className="card">
                <h3>Rate this paper</h3>
                <ActionForm
                  onSubmit={async (b) => {
                    await api("action", {
                      action: "rate",
                      paperId: id,
                      rating: +b.rating,
                    });
                    setMessage("Thank you. Your rating is saved.");
                  }}
                >
                  <label>
                    Rating
                    <select name="rating">
                      {[5, 4, 3, 2, 1].map((n) => (
                        <option key={n}>{n}</option>
                      ))}
                    </select>
                  </label>
                  <button className="secondary">Save rating</button>
                </ActionForm>
              </section>
            )}
          </aside>
        </div>
      )}
    </>
  );
}
export function Attempt({ id }) {
  const router = useRouter(),
    { data, error } = useData("attempts/" + id),
    [answers, setAnswers] = useState({}),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [err, setErr] = useState(""),
    [clock, setClock] = useState(() => Date.now()),
    [ready, setReady] = useState(false);
  const saveQueue = useRef(Promise.resolve());
  const expired = Boolean(
    data?.quizDeadline && clock >= Date.parse(data.quizDeadline),
  );
  useEffect(() => {
    if (!data?.quizDeadline) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [data?.quizDeadline]);
  useEffect(() => {
    if (
      !ready ||
      data?.id !== id ||
      !data?.quizDeadline ||
      data.submitted_at ||
      busy ||
      expired
    )
      return;
    const timer = setTimeout(() => {
      saveQueue.current = saveQueue.current
        .catch(() => {})
        .then(() => api("answers/" + id, { answers }))
        .then(() => {
          setMessage("Quiz answers autosaved.");
          setErr("");
        })
        .catch((e) => setErr("Answers have not been saved: " + e.message));
    }, 300);
    return () => clearTimeout(timer);
  }, [
    answers,
    ready,
    data?.quizDeadline,
    data?.submitted_at,
    data?.id,
    busy,
    expired,
    id,
  ]);
  useEffect(() => {
    if (!expired || data?.submitted_at) return;
    api("attempts/" + id)
      .then((saved) => setAnswers(saved.answers))
      .catch((e) => setErr(e.message));
  }, [expired, data?.submitted_at, id]);
  useEffect(() => {
    if (data) {
      setAnswers(data.answers);
      setReady(true);
    }
  }, [data]);
  useEffect(() => {
    const fn = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", fn);
    return () => window.removeEventListener("beforeunload", fn);
  }, []);
  if (!data)
    return (
      <>
        <Loading error={error} />
      </>
    );
  return (
    <>
      <Heading
        eyebrow="YOUR FOCUS SESSION"
        title={data.title}
        description={
          data.quizDeadline
            ? "Quick Quiz · five minutes. Answers autosave while you work; only answers saved before time runs out are marked."
            : "Take your time. Show your working. Every attempt is a step forward."
        }
      />
      <ErrorBox error={err} />
      {data.quizDeadline && !data.submitted_at && (
        <div className="notice" role="timer" aria-label="Quiz time remaining">
          {expired
            ? "Time is up. Submit your saved answers for marking."
            : `${Math.floor(Math.max(0, Date.parse(data.quizDeadline) - clock) / 60000)}:${String(Math.floor(Math.max(0, Date.parse(data.quizDeadline) - clock) / 1000) % 60).padStart(2, "0")} remaining`}
        </div>
      )}
      {message && (
        <div role="status" className="notice">
          {message}
        </div>
      )}
      {data.submitted_at ? (
        <Empty
          title="This attempt is complete."
          href="/results"
          label="See your results"
        />
      ) : (
        <>
          <div className="toolbar">
            <Badge>{data.subject}</Badge>
            <span>
              {Object.values(answers).filter((x) => x.trim()).length} /{" "}
              {data.content.questions.length} answered
            </span>
            <button
              className="secondary"
              disabled={busy || expired}
              onClick={async () => {
                try {
                  await saveQueue.current;
                  await api("answers/" + id, { answers });
                  setMessage("Draft answers saved.");
                } catch (e) {
                  setErr(e.message);
                }
              }}
            >
              Save draft
            </button>
          </div>
          <fieldset disabled={!ready || busy || expired}>
            <ExamPaper
              title={data.title}
              content={data.content}
              answers={answers}
              onAnswer={(q, a) => setAnswers((x) => ({ ...x, [q]: a }))}
            />
          </fieldset>
          <div className="sticky-actions">
            <span className="muted">Submitting locks this attempt.</span>
            <button
              disabled={busy}
              onClick={async () => {
                if (
                  !window.confirm(
                    "Submit this attempt for marking? You cannot edit answers after submission.",
                  )
                )
                  return;
                setBusy(true);
                setErr("");
                try {
                  await saveQueue.current;
                  const r = await api("submit/" + id, { answers });
                  router.push("/results/" + r.id);
                } catch (e) {
                  setErr(e.message);
                  setBusy(false);
                }
              }}
            >
              {busy ? "Checking your answers…" : "Submit for marking →"}
            </button>
          </div>
        </>
      )}
    </>
  );
}
