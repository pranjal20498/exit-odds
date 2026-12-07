import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { address, AccountRole } from '@solana/kit';
import { createMarketConfigBuilder, Side } from '@ellipsis-labs/rise';
import { findSdkLocalnetProgramPaths, SdkLocalnetContext } from '@ellipsis-labs/rise/litesvm';
import { PublicKey, SystemProgram, type TransactionInstruction } from '@solana/web3.js';
import {
  ATOMS_PER_USDC, decodeOffer, fundInstructions, offerAddress, orderInstructions, reclaimInstruction,
  tokenAddress, type NativeAccounts, type Terms,
} from '../src/chain/contract.ts';

const program = new PublicKey('8SqoyQg5YFY2Q2NhXnVBoJwoBRLnTuEeFx78GicFVCrZ');
const key = (value: string) => new PublicKey(value);
const asRise = ({ programId, keys, data }: TransactionInstruction) => ({
  programAddress: address(programId.toBase58()),
  data: new Uint8Array(data),
  accounts: keys.map(({ pubkey, isSigner, isWritable }) => ({
    address: address(pubkey.toBase58()),
    role: isSigner
      ? (isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER)
      : (isWritable ? AccountRole.WRITABLE : AccountRole.READONLY),
  })),
});

test('funds exact SOL exits and settles authenticated Phoenix fills atomically', async (test) => {
  const paths = findSdkLocalnetProgramPaths();
  assert.ok(paths, 'Provide the Phoenix SBF artifact paths.');
  const market = createMarketConfigBuilder()
    .symbol('SOL').baseLotDecimals(2).tickSizeInQuoteLotsPerBaseLot(100n)
    .fees({ takerFeeMicro: 500, makerFeeMicro: 0 }).openInterestCap(1_000_000n).build();
  for (const [index, filled] of [42, 64, 0, 56, null].entries()) {
    await test.test(filled === null ? 'expired' : `${filled} SOL`, async () => {
      const context = await SdkLocalnetContext.builder(paths)
        .marketWithPrice(market, { value: 60_000n, expo: 3 })
        .extraProgram({ programId: address(program.toBase58()), path: '../backend/program/target/deploy/exit_odds_program.so' })
        .build();
      const mint = key(context.fakeUsdcMint());
      const trader = context.getActor('taker0');
      const maker = context.getActor('taker1');
      const liquidity = context.getActor('orderbookTrader');
      const traderKey = key(trader.pubkey);
      const makerKey = key(maker.pubkey);
      const config = context.fixture.addresses;
      const sol = context.getMarket('SOL');
      const venue: NativeAccounts = {
        phoenix: key(context.fixture.programs.phoenixEternal),
        log: key(config.logAuthority), config: key(config.globalConfig), assetMap: key(config.perpAssetMap),
        book: key(sol.orderbook), spline: key(sol.spline),
        index: config.globalTraderIndex.map(key), buffer: config.activeTraderBuffer.map(key),
      };
      const traderToken = address(tokenAddress(traderKey, mint).toBase58());
      const makerToken = address(tokenAddress(makerKey, mint).toBase58());
      await context.fundCollateral(trader, 'USDC', 1000n * ATOMS_PER_USDC);
      await context.fundCollateral(maker, 'USDC', 1000n * ATOMS_PER_USDC);
      await context.removeSplineLiquidity('SOL');
      async function rest(side: Side, size: number) {
        if (size > 0) await context.trySend([await context.postOnlyOrder(liquidity, 'SOL', side, size, 60)], liquidity);
      }
      const advanceTo = (time: number) => {
        const clock = context.vm.getClock();
        clock.unixTimestamp = BigInt(time);
        context.vm.setClock(clock);
      };
      const now = Number(context.vm.getClock().unixTimestamp);
      await rest(Side.Ask, 100);
      await context.trySend([await context.marketOrder(trader, 'SOL', Side.Bid, 100, 60)], trader);
      await rest(Side.Bid, 30);
      const terms: Terms = {
        trader: traderKey, traderAccount: key(trader.traderAccount), market: venue.book,
        nonce: BigInt(index + 1), startsAt: now + 30, offerExpiresAt: now + 20,
        initialLots: 10_000n, exitLots: 7_000n, lotsPerSol: 100n, exitLimitTicks: 5988n,
        trimLimitTicks: 5988n, referenceTicks: 6000n, maxTrimCost: 8n * ATOMS_PER_USDC,
        premium: 21n * ATOMS_PER_USDC,
      };
      const id = offerAddress(program, makerKey, terms);
      const vault = address(tokenAddress(id, mint).toBase58());
      const receipt = () => {
        const account = context.vm.getAccount(address(id.toBase58()));
        assert.ok(account.exists);
        return decodeOffer(id, Buffer.from(account.data));
      };
      const cashBefore = context.tokenAmount(traderToken);
      const makerBefore = context.tokenAmount(makerToken);
      await context.trySend(fundInstructions(program, makerKey, mint, venue, terms).map(asRise), maker);
      assert.equal(context.tokenAmount(vault), 70n * ATOMS_PER_USDC);
      await context.trySend(orderInstructions(program, receipt(), venue, 'accept').map(asRise), trader);
      assert.equal(receipt().state, 'Accepted');
      assert.equal(context.tokenAmount(traderToken), cashBefore - 21n * ATOMS_PER_USDC);

      if (filled === null) {
        advanceTo(terms.startsAt + 30);
        await context.trySend([asRise(reclaimInstruction(program, receipt()))], maker);
        assert.equal(receipt().state, 'Expired');
        assert.equal(context.tokenAmount(makerToken), makerBefore + 21n * ATOMS_PER_USDC);
      } else {
        await rest(Side.Bid, filled);
        const exercise = orderInstructions(program, receipt(), venue, 'exercise');
        await assert.rejects(context.trySend(exercise.map(asRise), trader));
        advanceTo(terms.startsAt);
        await assert.rejects(context.trySend([...exercise, SystemProgram.transfer({
          fromPubkey: traderKey, toPubkey: makerKey, lamports: 1,
        })].map(asRise), trader));
        assert.equal(receipt().state, 'Accepted');
        await context.trySend(exercise.map(asRise), trader);
        const pays = filled < 56;
        assert.equal(receipt().state, pays ? 'Underfilled' : 'Filled');
        assert.equal(receipt().fillLots, BigInt(filled) * 100n);
        assert.equal(context.tokenAmount(traderToken), cashBefore + (pays ? 49n : -21n) * ATOMS_PER_USDC);
        assert.equal(context.tokenAmount(makerToken), makerBefore + (pays ? -49n : 21n) * ATOMS_PER_USDC);
        await assert.rejects(context.trySend(exercise.map(asRise), trader));
      }
      assert.equal(context.tokenAmount(vault), 0n);
    });
  }
});
