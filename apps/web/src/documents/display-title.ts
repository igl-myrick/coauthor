/** The title the app shows for a document: an empty or blank one is "Untitled document". */
export function displayTitle(title: string): string {
  return title.trim() === '' ? 'Untitled document' : title;
}
