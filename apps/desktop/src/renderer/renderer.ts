import "./index.css";

const info = await window.desktop.getAppInfo();

const list = document.querySelector<HTMLDListElement>("#app-info");

if (list) {
  for (const [key, value] of Object.entries(info)) {
    const term = document.createElement("dt");
    const description = document.createElement("dd");

    term.textContent = key;
    description.textContent = value;
    list.append(term, description);
  }
}
