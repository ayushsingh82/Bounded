/**
 * "Built on Cardano" lockup. The logo is the Cardano Foundation's official file
 * (https://cardano.org/brand-assets/), used unaltered.
 */
export function BuiltOn({ white }: { white?: boolean }) {
  return (
    <a className="builton" href="https://cardano.org" target="_blank" rel="noreferrer">
      <span>Built on</span>
      <img src={`/cardano/cardano-horizontal-${white ? "white" : "blue"}.svg`} alt="Cardano" width={125} height={25} />
    </a>
  );
}
