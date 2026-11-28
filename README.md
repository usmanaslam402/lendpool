# lendpool

A small single-asset lending pool. Suppliers deposit a stablecoin and earn interest, borrowers post ETH as collateral and borrow against it, and anyone can liquidate positions that fall below the safety threshold.

The repo has two parts that follow the same rules:

- `src/pool.js` is a JavaScript reference model with a test suite. It is the quickest way to see how the maths behaves.
- `contracts/LendingPool.sol` is the Solidity version of the same design.

The contract is a learning project. It has not been audited and uses an owner-set price instead of a real oracle, so don't deploy it with real funds.

## How it works

Interest rates depend on utilization (borrows divided by deposits). Below an optimal utilization of 80% the rate climbs slowly, and above it the rate climbs steeply to pull liquidity back in. Suppliers receive the borrow interest minus a 10% reserve cut.

Balances are stored as scaled amounts multiplied by a growing index, so interest accrues for every account without looping over users.

A borrower can take out up to 75% of their collateral's value. A position becomes liquidatable when collateral value times 0.8 drops below the debt. A liquidator can repay at most half the debt in one call and receives the repaid value in collateral plus a 5% bonus.

## Run the tests

```
npm test
```

Needs Node 20 or later and no dependencies.

## License

MIT
