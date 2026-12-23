import type { AgentDetails, AgentType, Category, Product } from '../types';
import BigNumber from 'bignumber.js';
import { roundMoney } from './orderMoney.ts';

type PricingProduct = Pick<Product, 'prices' | 'category' | 'saleMode' | 'metersPerCarton' | 'cartonPackNeedsReview'>;

const isMeterPricedCarton = (product: PricingProduct, categories: Category[]) =>
  product.saleMode !== 'PIECE' && categories.some(c => c.name === product.category && c.type === 'STYROFOAM');

export const needsCartonPackReview = (product: PricingProduct | undefined, categories: Category[]) =>
  Boolean(product && isMeterPricedCarton(product, categories) && (product.cartonPackNeedsReview || !(product.metersPerCarton > 0)));

export const getFoamCartonPrice = (pricePerMeter: number, metersPerCarton: number) =>
  roundMoney(new BigNumber(pricePerMeter).times(metersPerCarton));

export const getAgentPriceIncreasePercent = (agentDetails?: Pick<AgentDetails, 'priceIncreasePercent'> | null) => {
  const value = Number(agentDetails?.priceIncreasePercent || 0);
  return Number.isFinite(value) && value > 0 ? value : 0;
};

export const applyPriceIncrease = (price: number, increasePercent?: number) => {
  const basePrice = Number(price || 0);
  const percent = Number(increasePercent || 0);
  if (!Number.isFinite(basePrice) || basePrice <= 0) return 0;
  if (!Number.isFinite(percent) || percent <= 0) return basePrice;
  return roundMoney(new BigNumber(percent).shiftedBy(-2).plus(1).times(basePrice));
};

const getTierPrices = (product: PricingProduct | undefined, tier: AgentType | undefined, categories: Category[], increasePercent: number) => {
  const basePrices = product && tier ? product.prices?.[tier] : undefined;
  const pricePerMeter = applyPriceIncrease(basePrices?.pricePerMeter || 0, increasePercent);
  let pricePerCarton = applyPriceIncrease(basePrices?.pricePerCarton || 0, increasePercent);
  if (product && isMeterPricedCarton(product, categories)) {
    pricePerCarton = needsCartonPackReview(product, categories) ? 0 : getFoamCartonPrice(pricePerMeter, product.metersPerCarton);
  }
  return { pricePerCarton, pricePerMeter };
};

export const getCatalogTierPrices = (product: PricingProduct, tier: AgentType, categories: Category[]) =>
  getTierPrices(product, tier, categories, 0);

export const getAdjustedProductPrices = (product: PricingProduct | undefined, agentDetails: Pick<AgentDetails, 'type' | 'priceIncreasePercent'> | null | undefined, categories: Category[]) => {
  const increasePercent = getAgentPriceIncreasePercent(agentDetails);
  return { ...getTierPrices(product, agentDetails?.type, categories, increasePercent), increasePercent };
};

export const getCartProductPrices = (product: Product | undefined, agentDetails: AgentDetails | null | undefined,
  snapshot: { productSaleMode?: string; unitPriceCarton?: number; unitPriceMeter?: number }, editing: boolean, categories: Category[]) => {
  const preserve = editing || (snapshot.productSaleMode && snapshot.productSaleMode !== (product?.saleMode || 'CARTON'));
  if (preserve && Number.isFinite(snapshot.unitPriceCarton) && Number.isFinite(snapshot.unitPriceMeter)) {
    return { pricePerCarton: Number(snapshot.unitPriceCarton), pricePerMeter: Number(snapshot.unitPriceMeter), increasePercent: 0 };
  }
  return getAdjustedProductPrices(product, agentDetails, categories);
};
