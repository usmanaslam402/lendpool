// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice Educational single-asset lending pool. Not audited; do not deploy with real funds.
contract LendingPool {
    IERC20 public immutable asset;
    address public owner;

    uint256 public constant WAD = 1e18;
    uint256 public constant YEAR = 365 days;
    uint256 public baseRate = 0.02e18;
    uint256 public slope1 = 0.08e18;
    uint256 public slope2 = 0.75e18;
    uint256 public optimal = 0.8e18;
    uint256 public reserveFactor = 0.1e18;
    uint256 public collateralFactor = 0.75e18;
    uint256 public liquidationThreshold = 0.8e18;
    uint256 public liquidationBonus = 0.05e18;
    uint256 public closeFactor = 0.5e18;

    uint256 public supplyIndex = WAD;
    uint256 public borrowIndex = WAD;
    uint256 public lastAccrual;
    uint256 public totalSupplyScaled;
    uint256 public totalDebtScaled;
    uint256 public reserves;
    uint256 public ethPrice; // asset units (18 decimals) per 1 ETH

    mapping(address => uint256) public supplyScaled;
    mapping(address => uint256) public debtScaled;
    mapping(address => uint256) public collateral; // wei

    event Deposit(address indexed user, uint256 amount);
    event Withdraw(address indexed user, uint256 amount);
    event Borrow(address indexed user, uint256 amount);
    event Repay(address indexed user, uint256 amount);
    event Liquidate(address indexed borrower, address indexed liquidator, uint256 repaid, uint256 seizedWei);

    modifier onlyOwner() { require(msg.sender == owner, "owner only"); _; }

    constructor(IERC20 _asset, uint256 _ethPrice) {
        asset = _asset;
        owner = msg.sender;
        ethPrice = _ethPrice;
        lastAccrual = block.timestamp;
    }

    function setPrice(uint256 p) external onlyOwner { ethPrice = p; }

    function totalDeposits() public view returns (uint256) { return totalSupplyScaled * supplyIndex / WAD; }
    function totalBorrows() public view returns (uint256) { return totalDebtScaled * borrowIndex / WAD; }
    function balanceOf(address u) public view returns (uint256) { return supplyScaled[u] * supplyIndex / WAD; }
    function debtOf(address u) public view returns (uint256) { return debtScaled[u] * borrowIndex / WAD; }

    function utilization() public view returns (uint256) {
        uint256 d = totalDeposits();
        return d == 0 ? 0 : totalBorrows() * WAD / d;
    }

    function borrowRate() public view returns (uint256) {
        uint256 u = utilization();
        if (u <= optimal) return baseRate + slope1 * u / optimal;
        return baseRate + slope1 + slope2 * (u - optimal) / (WAD - optimal);
    }

    function accrue() public {
        uint256 dt = block.timestamp - lastAccrual;
        if (dt == 0) return;
        lastAccrual = block.timestamp;
        uint256 rate = borrowRate();
        uint256 interest = totalBorrows() * rate * dt / YEAR / WAD;
        uint256 deposits = totalDeposits();
        uint256 toSuppliers = interest * (WAD - reserveFactor) / WAD;
        if (deposits > 0) supplyIndex += supplyIndex * toSuppliers / deposits;
        reserves += interest - toSuppliers;
        borrowIndex += borrowIndex * rate * dt / YEAR / WAD;
    }

    function deposit(uint256 amount) external {
        require(amount > 0, "zero");
        accrue();
        require(asset.transferFrom(msg.sender, address(this), amount), "transfer");
        uint256 s = amount * WAD / supplyIndex;
        supplyScaled[msg.sender] += s;
        totalSupplyScaled += s;
        emit Deposit(msg.sender, amount);
    }

    function withdraw(uint256 amount) external {
        accrue();
        require(amount > 0 && amount <= balanceOf(msg.sender), "balance");
        uint256 s = amount * WAD / supplyIndex;
        if (s > supplyScaled[msg.sender]) s = supplyScaled[msg.sender];
        supplyScaled[msg.sender] -= s;
        totalSupplyScaled -= s;
        require(asset.transfer(msg.sender, amount), "liquidity");
        emit Withdraw(msg.sender, amount);
    }

    function depositCollateral() external payable {
        require(msg.value > 0, "zero");
        collateral[msg.sender] += msg.value;
    }

    function withdrawCollateral(uint256 weiAmount) external {
        accrue();
        require(weiAmount <= collateral[msg.sender], "collateral");
        collateral[msg.sender] -= weiAmount;
        require(debtOf(msg.sender) <= collateral[msg.sender] * ethPrice / WAD * collateralFactor / WAD, "undercollateralized");
        (bool ok, ) = msg.sender.call{value: weiAmount}("");
        require(ok, "send");
    }

    function borrow(uint256 amount) external {
        accrue();
        require(amount > 0, "zero");
        uint256 newDebt = debtOf(msg.sender) + amount;
        require(newDebt <= collateral[msg.sender] * ethPrice / WAD * collateralFactor / WAD, "limit");
        uint256 s = amount * WAD / borrowIndex;
        debtScaled[msg.sender] += s;
        totalDebtScaled += s;
        require(asset.transfer(msg.sender, amount), "liquidity");
        emit Borrow(msg.sender, amount);
    }

    function repay(uint256 amount) external returns (uint256 paid) {
        accrue();
        paid = _repay(msg.sender, msg.sender, amount);
    }

    function healthFactor(address u) public view returns (uint256) {
        uint256 debt = debtOf(u);
        if (debt == 0) return type(uint256).max;
        return collateral[u] * ethPrice / WAD * liquidationThreshold / debt;
    }

    function liquidate(address borrower, uint256 repayAmount) external {
        accrue();
        require(healthFactor(borrower) < WAD, "healthy");
        uint256 maxRepay = debtOf(borrower) * closeFactor / WAD;
        if (repayAmount > maxRepay) repayAmount = maxRepay;
        uint256 paid = _repay(msg.sender, borrower, repayAmount);
        uint256 seize = paid * (WAD + liquidationBonus) / WAD * WAD / ethPrice;
        if (seize > collateral[borrower]) seize = collateral[borrower];
        collateral[borrower] -= seize;
        (bool ok, ) = msg.sender.call{value: seize}("");
        require(ok, "send");
        emit Liquidate(borrower, msg.sender, paid, seize);
    }

    function _repay(address payer, address borrower, uint256 amount) internal returns (uint256 paid) {
        uint256 debt = debtOf(borrower);
        paid = amount > debt ? debt : amount;
        require(asset.transferFrom(payer, address(this), paid), "transfer");
        uint256 s = paid * WAD / borrowIndex;
        if (s > debtScaled[borrower]) s = debtScaled[borrower];
        debtScaled[borrower] -= s;
        totalDebtScaled -= s;
        emit Repay(borrower, paid);
    }
}
