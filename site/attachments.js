// Pending PDFs live in this tab only. Never put file bytes in chat history.
const $ = (id) => document.getElementById(id);
const maxBytes = 16 * 1024 * 1024;
export function attachPDF(input) {
  const picker = $('pdfFile'),
    button = $('pdfAttach'),
    chip = $('pdfChip'),
    area = $('aiComposer');
  const list = $('pdfList'),
    error = $('pdfError');
  let files = [];
  const examples = new WeakSet();
  function render() {
    list.replaceChildren();
    for (const file of files) {
      const row = document.createElement('div'),
        badge = document.createElement('b');
      const name = document.createElement('span'),
        remove = document.createElement('button');
      badge.textContent = 'PDF';
      name.textContent = name.title = file.name;
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', 'Remove ' + file.name);
      remove.onclick = () => {
        files = files.filter((f) => f !== file);
        render();
        input.focus();
      };
      row.append(badge, name, remove);
      list.append(row);
    }
    chip.hidden = !files.length;
    error.hidden = true;
    input.placeholder = files.length
      ? 'Which part, package and connections?'
      : 'Ask about your board…';
  }
  function clear() {
    files = [];
    picker.value = '';
    render();
  }
  function select(selection, example = false) {
    if (button.disabled || !selection.length) return;
    const next = example ? files.filter((file) => !examples.has(file)) : files.slice();
    for (const file of selection) {
      if (!file.name.toLowerCase().endsWith('.pdf') || !file.size) {
        error.textContent = 'Choose nonempty PDF files. No files added.';
        error.hidden = false;
        return;
      }
      if (
        !next.some(
          (f) =>
            f.name === file.name && f.size === file.size && f.lastModified === file.lastModified,
        )
      )
        next.push(file);
    }
    if (next.reduce((sum, f) => sum + f.size, 0) > maxBytes) {
      error.textContent = 'PDFs must total 16 MiB or less. No files added.';
      error.hidden = false;
      return;
    }
    if (example) for (const file of selection) examples.add(file);
    files = next;
    render();
    input.focus();
    return true;
  }
  button.onclick = () => picker.click();
  picker.onchange = () => {
    select(picker.files);
    picker.value = '';
  };
  area.ondragover = (e) => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  };
  area.ondrop = (e) => {
    if (e.dataTransfer.files.length) {
      e.preventDefault();
      select(e.dataTransfer.files);
    }
  };
  return {
    clear,
    addExamples: (files) => select(files, true),
    removeExamples() {
      files = files.filter((file) => !examples.has(file));
      render();
    },
    get files() {
      return files.slice();
    },
    set disabled(value) {
      button.disabled = picker.disabled = value;
      for (const remove of list.querySelectorAll('button')) remove.disabled = value;
    },
    async encode(pdf, signal) {
      if ((await pdf.slice(0, 5).text()) !== '%PDF-')
        throw Error(pdf.name + ' is not a valid PDF. Remove it and try again.');
      signal.throwIfAborted();
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(Error('Cannot read ' + pdf.name + '.'));
        reader.readAsDataURL(pdf);
      });
      signal.throwIfAborted();
      return {
        type: 'document',
        title: pdf.name,
        source: { type: 'base64', media_type: 'application/pdf', data },
      };
    },
  };
}
