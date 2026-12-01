export default function LabelPreviewNavigation({ page, pages, unit, onPage }: {
  page: number;
  pages: number;
  unit: string;
  onPage: (index: number) => void;
}) {
  return <>
    <button type="button" disabled={page === 0} onClick={() => onPage(page - 1)}>Forrige {unit}</button>
    <span aria-live="polite">{pages ? page + 1 : 0} av {pages}</span>
    <button type="button" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>Neste {unit}</button>
  </>;
}
