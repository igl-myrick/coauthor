/** Saves `html` as a file named `fileName`, through the browser's own download. */
export function downloadHtml(html: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Later, not in this task: Safari cancels a download whose file is let go at once.
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 0);
  }
}
