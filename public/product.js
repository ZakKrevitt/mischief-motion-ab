// The demo product page: ask the A/B handler for this visitor's arm, show it, count the click.
// Plain JavaScript, no build step. On a real store this is the snippet you add to the product page.

const $ = (id) => document.getElementById(id);

async function main() {
  const list = await fetch("/ab").then((r) => r.json());
  const wanted = new URLSearchParams(location.search).get("id");
  const exp = list.experiments.find((e) => e.id === wanted) ?? list.experiments[0];
  if (!exp) {
    $("empty").hidden = false;
    return;
  }
  const res = await fetch(`/ab/${encodeURIComponent(exp.id)}`);
  const arm = await res.json();
  if (!res.ok) throw new Error(arm.error ?? `The A/B handler answered ${res.status}.`);

  document.title = exp.name;
  $("title").textContent = exp.name;
  $("arm-name").textContent = arm.arm === "still" ? "still image" : arm.arm;
  $("results-link").href = `/results.html?id=${encodeURIComponent(exp.id)}`;

  const stage = $("stage");
  if (arm.kind === "video") {
    const video = document.createElement("video");
    Object.assign(video, { src: arm.src, poster: arm.poster, muted: true, loop: true, autoplay: true, playsInline: true });
    video.setAttribute("aria-label", exp.name);
    stage.append(video);
  } else {
    const img = document.createElement("img");
    Object.assign(img, { src: arm.src, alt: exp.name });
    stage.append(img);
  }
  $("product").hidden = false;

  $("buy").addEventListener("click", async () => {
    const button = $("buy");
    button.disabled = true;
    $("status").textContent = "Adding";
    try {
      const r = await fetch(`/ab/${encodeURIComponent(exp.id)}/click`, { method: "POST" });
      if (!r.ok) throw new Error((await r.json()).error);
      $("status").textContent = "Added. The click is counted for your arm.";
    } catch (err) {
      $("status").textContent = `The click was not counted: ${err.message}`;
    } finally {
      button.disabled = false;
    }
  });
}

main().catch((err) => {
  $("error-text").textContent = err.message;
  $("error").hidden = false;
});
