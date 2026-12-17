import NumberFlow from "@number-flow/react";

const FORMAT = {
  style: "currency",
  currency: "PHP",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
};

export default function MoneyFlow({ value, className }) {
  return (
    <NumberFlow
      value={Number(value) || 0}
      locales="en-PH"
      format={FORMAT}
      className={className}
    />
  );
}
