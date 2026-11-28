// Reference model of a single-asset lending pool with ETH-style collateral.
// Rates follow a two-slope utilization curve; balances use interest indexes.

export class LendingPool {
  constructor({
    baseRate = 0.02,
    slope1 = 0.08,
    slope2 = 0.75,
    optimal = 0.8,
    reserveFactor = 0.1,
    collateralFactor = 0.75,
    liquidationThreshold = 0.8,
    liquidationBonus = 0.05,
    closeFactor = 0.5,
  } = {}) {
    Object.assign(this, {
      baseRate, slope1, slope2, optimal, reserveFactor,
      collateralFactor, liquidationThreshold, liquidationBonus, closeFactor,
    });
    this.cash = 0;
    this.reserves = 0;
    this.supplyIndex = 1;
    this.borrowIndex = 1;
    this.supplyScaled = new Map();
    this.debtScaled = new Map();
    this.collateral = new Map();
    this.totalSupplyScaled = 0;
    this.totalDebtScaled = 0;
  }

  get totalDeposits() { return this.totalSupplyScaled * this.supplyIndex; }
  get totalBorrows() { return this.totalDebtScaled * this.borrowIndex; }

  utilization() {
    const d = this.totalDeposits;
    return d === 0 ? 0 : this.totalBorrows / d;
  }

  borrowRate() {
    const u = this.utilization();
    if (u <= this.optimal) return this.baseRate + (this.slope1 * u) / this.optimal;
    return this.baseRate + this.slope1 +
      (this.slope2 * (u - this.optimal)) / (1 - this.optimal);
  }

  supplyRate() {
    return this.borrowRate() * this.utilization() * (1 - this.reserveFactor);
  }

  // Advance time by `years` and accrue interest on all positions.
  accrue(years) {
    if (years <= 0) return;
    const rate = this.borrowRate();
    const interest = this.totalBorrows * rate * years;
    const deposits = this.totalDeposits;
    const toSuppliers = interest * (1 - this.reserveFactor);
    if (deposits > 0) this.supplyIndex *= 1 + toSuppliers / deposits;
    this.reserves += interest - toSuppliers;
    this.borrowIndex *= 1 + rate * years;
  }

  balanceOf(user) { return (this.supplyScaled.get(user) ?? 0) * this.supplyIndex; }
  debtOf(user) { return (this.debtScaled.get(user) ?? 0) * this.borrowIndex; }
  collateralOf(user) { return this.collateral.get(user) ?? 0; }

  deposit(user, amount) {
    positive(amount);
    const s = amount / this.supplyIndex;
    this.supplyScaled.set(user, (this.supplyScaled.get(user) ?? 0) + s);
    this.totalSupplyScaled += s;
    this.cash += amount;
  }

  withdraw(user, amount) {
    positive(amount);
    if (amount > this.balanceOf(user) + 1e-9) throw new Error('insufficient balance');
    if (amount > this.cash) throw new Error('insufficient liquidity');
    const s = Math.min(amount / this.supplyIndex, this.supplyScaled.get(user));
    this.supplyScaled.set(user, this.supplyScaled.get(user) - s);
    this.totalSupplyScaled -= s;
    this.cash -= amount;
  }

  depositCollateral(user, amount) {
    positive(amount);
    this.collateral.set(user, this.collateralOf(user) + amount);
  }

  withdrawCollateral(user, amount, price) {
    positive(amount);
    if (amount > this.collateralOf(user)) throw new Error('insufficient collateral');
    const left = this.collateralOf(user) - amount;
    if (this.debtOf(user) > left * price * this.collateralFactor + 1e-9) {
      throw new Error('would be undercollateralized');
    }
    this.collateral.set(user, left);
  }

  borrow(user, amount, price) {
    positive(amount);
    if (amount > this.cash) throw new Error('insufficient liquidity');
    const newDebt = this.debtOf(user) + amount;
    if (newDebt > this.collateralOf(user) * price * this.collateralFactor + 1e-9) {
      throw new Error('borrow exceeds collateral limit');
    }
    const s = amount / this.borrowIndex;
    this.debtScaled.set(user, (this.debtScaled.get(user) ?? 0) + s);
    this.totalDebtScaled += s;
    this.cash -= amount;
  }

  repay(user, amount) {
    positive(amount);
    const pay = Math.min(amount, this.debtOf(user));
    const s = Math.min(pay / this.borrowIndex, this.debtScaled.get(user) ?? 0);
    this.debtScaled.set(user, (this.debtScaled.get(user) ?? 0) - s);
    this.totalDebtScaled -= s;
    this.cash += pay;
    return pay;
  }

  healthFactor(user, price) {
    const debt = this.debtOf(user);
    if (debt === 0) return Infinity;
    return (this.collateralOf(user) * price * this.liquidationThreshold) / debt;
  }

  // Repay part of a borrower's debt and seize collateral plus a bonus.
  liquidate(borrower, repayAmount, price) {
    if (this.healthFactor(borrower, price) >= 1) throw new Error('position is healthy');
    const maxRepay = this.debtOf(borrower) * this.closeFactor;
    const repaid = this.repay(borrower, Math.min(repayAmount, maxRepay));
    const seize = Math.min(
      (repaid * (1 + this.liquidationBonus)) / price,
      this.collateralOf(borrower),
    );
    this.collateral.set(borrower, this.collateralOf(borrower) - seize);
    return { repaid, seized: seize };
  }
}

function positive(x) {
  if (!(x > 0) || !Number.isFinite(x)) throw new Error('amount must be positive');
}
