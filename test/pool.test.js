import test from 'node:test';
import assert from 'node:assert/strict';
import { LendingPool } from '../src/pool.js';

const PRICE = 2000;
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`);

function seeded() {
  const p = new LendingPool();
  p.deposit('lp', 100_000);
  p.depositCollateral('bob', 10);
  return p;
}

test('borrow within collateral limit works and reduces cash', () => {
  const p = seeded();
  p.borrow('bob', 10_000, PRICE);
  near(p.debtOf('bob'), 10_000);
  near(p.cash, 90_000);
});

test('borrow above the collateral factor is rejected', () => {
  const p = seeded();
  assert.throws(() => p.borrow('bob', 15_001, PRICE), /collateral limit/);
});

test('borrow rate rises with a steeper slope after the kink', () => {
  const p = new LendingPool();
  p.deposit('lp', 1000);
  p.depositCollateral('b', 2000);
  p.borrow('b', 800, 1);
  const atKink = p.borrowRate();
  near(atKink, 0.02 + 0.08);
  p.collateral.set('b', 1e6);
  p.borrow('b', 100, 1);
  assert.ok(p.borrowRate() > atKink + 0.3);
});

test('interest accrues to borrowers and suppliers, rest goes to reserves', () => {
  const p = seeded();
  p.borrow('bob', 12_000, PRICE);
  const debt0 = p.debtOf('bob');
  const supply0 = p.balanceOf('lp');
  p.accrue(1);
  assert.ok(p.debtOf('bob') > debt0);
  assert.ok(p.balanceOf('lp') > supply0);
  const interest = p.debtOf('bob') - debt0;
  near(p.balanceOf('lp') - supply0 + p.reserves, interest, 1e-4);
});

test('full repay clears debt and returns cash', () => {
  const p = seeded();
  p.borrow('bob', 5_000, PRICE);
  p.accrue(0.5);
  const owed = p.debtOf('bob');
  near(p.repay('bob', owed + 100), owed);
  near(p.debtOf('bob'), 0, 1e-9);
});

test('withdrawal is limited by available liquidity', () => {
  const p = seeded();
  p.borrow('bob', 14_000, PRICE);
  assert.throws(() => p.withdraw('lp', 100_000), /liquidity/);
  p.withdraw('lp', 86_000);
});

test('healthy positions cannot be liquidated', () => {
  const p = seeded();
  p.borrow('bob', 10_000, PRICE);
  assert.throws(() => p.liquidate('bob', 1000, PRICE), /healthy/);
});

test('price drop makes a position liquidatable, honoring the close factor', () => {
  const p = seeded();
  p.borrow('bob', 14_000, PRICE);
  const crash = 1500;
  assert.ok(p.healthFactor('bob', crash) < 1);
  const { repaid, seized } = p.liquidate('bob', 14_000, crash);
  near(repaid, 7_000);
  near(seized, (7_000 * 1.05) / crash);
  near(p.collateralOf('bob'), 10 - seized);
});

test('withdrawing collateral that would break the limit is rejected', () => {
  const p = seeded();
  p.borrow('bob', 10_000, PRICE);
  assert.throws(() => p.withdrawCollateral('bob', 5, PRICE), /undercollateralized/);
  p.withdrawCollateral('bob', 1, PRICE);
});
