// The results page: reads /ab/:id/results every 5 seconds and fills the table.

const $ = (id) => document.getElementById(id);
const pct = (r) => `${(r * 100).toFixed(1)}%`;
const points = (d) => `${d >= 0 ? "+" : "−"}${Math.abs(d * 100).toFixed(1)} pts`;
const size = (b) => (b == null ? "" : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} kB`);
const VERDICT = { "too-few": "Too few", better: "Better", worse: "Worse", "no-difference": "No difference" };

let current = null;

async function load() {
  const { experiments } = await fetch("/ab").then((r) => r.json());
  if (experiments.length === 0) {
    $("summary").textContent = "No experiment yet. Make one with npm run test-run -- <product photo>.";
    return;
  }
  const wanted = new URLSearchParams(location.search).get("id");
  current = experiments.find((e) => e.id === wanted)?.id ?? experiments[0].id;
  if (experiments.length > 1) {
    const select = $("experiment");
    select.replaceChildren(...experiments.map((e) => new Option(e.name, e.id, false, e.id === current)));
    select.addEventListener("change", () => {
      current = select.value;
      history.replaceState(null, "", `?id=${encodeURIComponent(current)}`);
      refresh();
    });
    $("picker").hidden = false;
  }
  await refresh();
  setInterval(() => refresh().catch(() => {}), 5000);
}

async function refresh() {
  const res = await fetch(`/ab/${encodeURIComponent(current)}/results`);
  const r = await res.json();
  if (!res.ok) {
    $("summary").textContent = r.error;
    return;
  }
  $("heading").textContent = r.name;
  $("page-link").href = `/?id=${encodeURIComponent(r.id)}`;
  $("summary").textContent = r.summary;
  $("test-name").textContent = `${r.test}.`;
  $("rows").replaceChildren(
    ...r.arms.map((a) => {
      const tr = document.createElement("tr");
      const c = a.comparison;
      const cells = [
        a.kind === "still" ? `${a.label} (control)` : a.label,
        a.visitors.toLocaleString(),
        a.clickers.toLocaleString(),
        pct(a.rate),
        c ? points(c.difference) : "",
        c ? VERDICT[c.verdict] : "",
        size(a.bytes),
        c ? c.reason : "",
      ];
      cells.forEach((text, i) => {
        const td = document.createElement(i === 0 ? "th" : "td");
        if (i === 0) td.scope = "row";
        td.textContent = text;
        if (i === 5 && c) td.className = `verdict ${c.verdict}`;
        if (i === 7) td.className = "reason";
        tr.append(td);
      });
      return tr;
    }),
  );
  $("table-wrap").hidden = false;
}

load().catch((err) => {
  $("summary").textContent = `The results could not load: ${err.message}`;
});
