import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";

import { BuiltOn } from "@/components/BuiltOn";
import { FlowArt } from "@/components/FlowArt";
import { Icon } from "@/components/Icon";
import { Brand } from "@/components/Logo";
import { PaymentDemo } from "@/components/PaymentDemo";
import { Reveal } from "@/components/Reveal";
import "./landing.css";

const NAV = [["how", "How it works"], ["rules", "Rules"], ["fee", "Fee"], ["safety", "Safety"], ["faq", "FAQ"]];

const STEPS = [
  ["Owner creates a vault", "Lock ADA and choose the daily cap, the allowed recipients and the expiry."],
  ["Agent asks to pay", "From the chat or the endpoint. The service signs with the agent's key, never the owner's."],
  ["Cardano checks the rules", "The validator accepts the transaction only if every rule holds."],
];

const RULES = [
  ["gauge", "Daily cap", "A limit per UTC day. The vault's datum tracks what was already spent."],
  ["users", "Allowlist", "Only approved addresses, committed on chain as a Merkle root."],
  ["clock", "Expiry", "After the chosen date the agent can no longer spend."],
  ["pause", "Kill switch", "A pause flag from the ContractsLibrary Settings stops every agent payment."],
  ["lock", "No double spending", "Exactly one vault input and one continuing output per payment."],
  ["key", "Owner override", "The owner can withdraw, change the rules or swap the agent key at any time."],
];

/** [problem, result, verdict] */
const ATTACKS = [
  ["The agent is tricked into paying a stranger", "The address is not on the allowlist, so the transaction fails.", "Blocked"],
  ["The agent loops and keeps paying", "Payments stop when today's cap is used up.", "Capped"],
  ["The agent key or API key leaks", "The same limits apply to the thief, until the owner swaps the key.", "Limited"],
  ["The server is compromised", "It only holds the agent key. The owner key never touches it.", "Owner safe"],
];

/** Same collector as FEE in lib/onchain/vault.ts. */
const COLLECTOR = "addr_test1qz9qd6lw9er0vqxcftacxdyr97lg3r90t4ujlhuxzpnurv260pdl9tryjup6xhq6tdxzpjr93aw29kyeyn72pdgj7wlshp9lqz";

/** [big number, its unit, title, text] */
const FEES = [
  ["1%", "per agent payment", "One simple fee", "Pay 100 ADA and 1 ADA is recorded as fee. Creating, changing and withdrawing have no Bounded fee."],
  ["1 ADA", "before payout", "Collected in one go", "Cardano cannot send tiny amounts, so the vault records what it owes and pays once the total reaches 1 ADA (or 1 token in a stablecoin vault)."],
  ["0", "hidden charges", "Enforced on chain", "The contract fixes the rate and the collector. The agent cannot skip the fee, and nobody can take more than is owed."],
];

const FAQ = [
  ["Can it pay in a stablecoin?", "A vault can hold any one Cardano native token, with the same limits. The demo on preprod uses tUSD, a test token we mint ourselves, not a real stablecoin."],
  ["What does it cost?", "1% of each agent payment, plus the normal Cardano network fee. An unpaid total under 1 ADA is not collected when you close the vault."],
  ["What is the most I can lose?", "One daily cap for each day until you revoke the key or the vault expires, and only to addresses you approved."],
  ["Does the AI decide what is allowed?", "No. The rules are in an Aiken validator. The agent can only ask."],
  ["Is it audited or live on a public network?", "It is a hackathon prototype, deployed to the preprod test network. It is not audited and not on mainnet."],
];

/** Stagger: the nth item of a row appears a little after the one before it. */
const delay = (n: number) => ({ "--d": `${n * 90}ms` }) as CSSProperties;

const REQUEST = `curl -X POST http://localhost:8787/pay \\
  -H "Authorization: Bearer $API_KEY" \\
  -d '{ "recipient": "addr_test1...", "lovelace": "2000000" }'`;

const RESPONSE = `{
  "txHash": "...",
  "paidLovelace": "2000000",
  "recipient": "addr_test1...",
  "remainingTodayLovelace": "8000000"
}`;

/** A small picture of each rule at work. */
const VISUALS: Record<string, ReactNode> = {
  "Daily cap": (
    <>
      <p className="big">6 <small>/ 10 ADA left today</small></p>
      <div className="meterviz"><span /></div>
    </>
  ),
  Allowlist: (
    <ul className="rows">
      <li className="yes"><span>Data API</span><b>✓</b></li>
      <li className="yes"><span>Compute</span><b>✓</b></li>
      <li className="no"><span>Stranger</span><b>✕</b></li>
    </ul>
  ),
  Expiry: (
    <>
      <p className="big">7 <small>days left</small></p>
      <div className="days">{[0, 1, 2, 3, 4, 5, 6].map((d) => <i key={d} style={{ animationDelay: `${d * 0.2}s` }} />)}</div>
    </>
  ),
  "Kill switch": (
    <div className="switchviz"><span className="switch" /><em className="on">Payments on</em><em className="off">All paused</em></div>
  ),
  "No double spending": (
    <div className="io"><i>1 vault in</i><b>→</b><i>1 vault out</i></div>
  ),
  "Owner override": (
    <div className="keys"><i>Withdraw</i><i>Change rules</i><i>Swap agent key</i></div>
  ),
};

function Head({ kicker, title, sub }: { kicker: string; title: string; sub?: string }) {
  return (
    <div className="head" data-reveal>
      <p className="kicker">{kicker}</p>
      <h2>{title}</h2>
      {sub && <p className="sub">{sub}</p>}
    </div>
  );
}

export default function Landing() {
  return (
    <div className="lp">
      <Reveal />
      <header className="nav">
        <Link className="brand" href="/"><Brand /></Link>
        <nav aria-label="Sections">{NAV.map(([id, l]) => <a key={id} href={`#${id}`}>{l}</a>)}</nav>
        <Link className="pill solid sm" href="/dashboard">Open app</Link>
      </header>

      <main>
        <section className="panel hero">
          <span className="chip"><BuiltOn white /></span>
          <h1>A budget for your agent<span>, not your wallet.</span></h1>
          <p className="lead">A Cardano smart-contract vault for ADA or tokens, with a daily limit and approved recipients. The chain enforces them, even if the agent is wrong or hacked.</p>
          <div className="actions">
            <Link className="pill light" href="/dashboard">Open the dashboard</Link>
            <a className="pill line" href="#how">See how it works</a>
          </div>
          <PaymentDemo />
        </section>

        <div className="ticker" aria-hidden="true">
          <div>
            {[0, 1].map((copy) => (
              <span key={copy}>{RULES.concat(RULES).map(([icon, t], i) => <i key={i}><Icon name={icon!} />{t}</i>)}</span>
            ))}
          </div>
        </div>

        <section className="block" id="how">
          <Head kicker="How it works" title="Every payment checks the vault first." />
          <div className="how">
            <ol>
              {STEPS.map(([t, d], i) => (
                <li key={t} data-reveal style={delay(i)}><span className="num">{i + 1}</span><div><h4>{t}</h4><p>{d}</p></div></li>
              ))}
            </ol>
            <div className="art" data-reveal><FlowArt /></div>
          </div>
        </section>

        <section className="block" id="rules">
          <Head kicker="Rules" title="What the contract enforces" sub="These live in the validator, not in our server." />
          <div className="rules">
            {RULES.map(([, t, d], i) => (
              <div className="rule" key={t} data-reveal style={delay(i % 3)}>
                <div className="viz" aria-hidden="true">{VISUALS[t!]}</div>
                <h4>{t}</h4>
                <p>{d}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="block" id="api">
          <Head kicker="For agents" title="One request to pay." sub="Any agent with the API key can ask. The validator still decides." />
          <div className="code" data-reveal>
            <div><span>Request</span><pre>{REQUEST}</pre></div>
            <div><span>Response</span><pre>{RESPONSE}</pre></div>
          </div>
        </section>

        <section className="block" id="fee">
          <Head kicker="Fee" title="1% when your agent pays. Nothing else from us." sub="The Cardano network fee is separate and goes to the network." />
          <div className="rules">
            {FEES.map(([big, unit, t, d], i) => (
              <div className="rule" key={t} data-reveal style={delay(i)}>
                <div className="viz"><p className="big">{big} <small>{unit}</small></p></div>
                <h4>{t}</h4>
                <p>{d}</p>
              </div>
            ))}
          </div>
          <p className="collector">Fee collector on preprod: <a href={`https://preprod.cardanoscan.io/address/${COLLECTOR}`} target="_blank" rel="noreferrer">{COLLECTOR.slice(0, 20)}…{COLLECTOR.slice(-8)} ↗</a></p>
        </section>

        <section className="panel paper" id="cardano">
          <img src="/cardano/cardano-starburst-blue.svg" alt="" width={208} height={192} />
          <div data-reveal>
            <h2>Built for Cardano</h2>
            <p>The rules are an Aiken validator working on Cardano&apos;s eUTxO model: the vault&apos;s limits and today&apos;s spending travel with the funds. Transactions are built with MeshJS, and the pause switch comes from ContractsLibrary Settings.</p>
            <ul><li>Aiken</li><li>eUTxO</li><li>MeshJS</li><li>ContractsLibrary</li></ul>
          </div>
        </section>

        <section className="block" id="safety">
          <Head kicker="Safety" title="What goes wrong, and what happens" />
          <ol className="attacks">
            {ATTACKS.map(([problem, result, verdict], i) => (
              <li key={problem} data-reveal style={delay(i)}>
                <span className="no">{`0${i + 1}`}</span>
                <div><h4>{problem}</h4><p>{result}</p></div>
                <b>{verdict}</b>
              </li>
            ))}
          </ol>
        </section>

        <section className="block narrow" id="faq">
          <Head kicker="FAQ" title="Questions" />
          {FAQ.map(([q, a], i) => <details key={q} open={i === 0} data-reveal style={delay(i)}><summary>{q}</summary><p>{a}</p></details>)}
        </section>

        <section className="panel end">
          <h2>Set the limit<span>, and let it work.</span></h2>
          <p>You keep the keys, the rules and the off switch.</p>
          <Link className="pill light" href="/dashboard">Open the dashboard</Link>
        </section>
      </main>

      <footer>
        <span className="brand"><Brand /></span>
        <BuiltOn white />
        <small>A Cardano DevX Hackathon prototype. Not audited. The Cardano logo is a trademark of the Cardano Foundation.</small>
      </footer>
    </div>
  );
}
