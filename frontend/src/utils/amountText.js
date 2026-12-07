// "500 g", "1 bunch" — how an amount and its unit read together, or ''.
export default function amountText(entry) {
  return [entry.amount ?? '', entry.unit || ''].filter(Boolean).join(' ');
}
