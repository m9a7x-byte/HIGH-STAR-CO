import BigNumber from 'bignumber.js';

export const roundMoney = (amount: BigNumber.Value) =>
    new BigNumber(amount).decimalPlaces(2, BigNumber.ROUND_HALF_UP).toNumber();

export const formatOrderUnitPrice = new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 20
}).format;

export const calculateLineTotal = (quantity: number, unitPrice: number, meters = 0, meterPrice = 0) =>
    roundMoney(new BigNumber(quantity).times(unitPrice).plus(new BigNumber(meters).times(meterPrice)));

export const calculateOrderTotals = (
    items: ReadonlyArray<{ totalPrice: number }>,
    discountValue = 0,
    discountType = 'FIXED'
) => {
    const subTotal = items.reduce((sum, item) => sum.plus(roundMoney(item.totalPrice)), new BigNumber(0));
    const discount = discountType === 'PERCENT' ? subTotal.times(discountValue).shiftedBy(-2) : discountValue;
    return { subTotal: subTotal.toNumber(), total: roundMoney(subTotal.minus(discount)) };
};
