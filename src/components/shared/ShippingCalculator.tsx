import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Truck, Info } from 'lucide-react';
import { Card } from '../ui';
import { db } from '../../lib/db';
import { getRequiredVehicles, getShippingLoad, getVehicleFillPercentage, getVehicleOptions } from '../../lib/shipping';

interface ShippingCalculatorProps {
    cartonCount: number;
    bagCount?: number;
    bucketCount?: number;
    pieceCount?: number;
    targetVehicle?: string;
    onTargetVehicleChange?: (v: string) => void;
}

export const ShippingCalculator = ({ cartonCount, bagCount = 0, bucketCount = 0, pieceCount = 0, targetVehicle, onTargetVehicleChange }: ShippingCalculatorProps) => {
  const { t } = useTranslation();
  const [localSelectedType, setLocalSelectedType] = useState<'kia' | 'canter' | 'trailer'>('kia');
  const selectedType = targetVehicle ? (targetVehicle.toLowerCase() as 'kia'|'canter'|'trailer') : localSelectedType;
  const vehicleOptions = getVehicleOptions(db.vehicleConfig);
  const { capacity, label } = vehicleOptions.find(option => option.id === selectedType) ?? vehicleOptions[0];
  const totalUnits = getShippingLoad(cartonCount, bagCount);
  const count = getRequiredVehicles(totalUnits, capacity) ?? 0;
  const percentage = getVehicleFillPercentage(totalUnits, capacity, count);

  if ((bucketCount > 0 || pieceCount > 0) && totalUnits === 0) return <Card className="p-5 mt-6">{bucketCount > 0 && <p className="font-black text-[#0e3c63]">أصباغ: {bucketCount} سطلة</p>}{pieceCount > 0 && <p className="font-black text-[#0e3c63]">فلين: {pieceCount} قطعة</p>}<p className="text-sm text-gray-600 mt-2">شحن القطع والأصباغ يحدد حسب المقاس والوزن؛ لا تُحوّل إلى كارتونات في تقدير المركبات.</p></Card>;

  return (
    <Card className="p-5 bg-white border border-gray-100 shadow-sm mt-6">
      <div className="flex items-center gap-2 mb-4 border-b border-gray-100 pb-3">
        <div className="bg-blue-50 p-1.5 rounded-lg text-[#0e3c63]">
            <Truck size={18}/>
        </div>
        <h4 className="font-bold text-gray-800 text-sm">{t('agent_dashboard.shipping_calc')}</h4>
      </div>

      {bucketCount > 0 && <p className="mb-4 p-3 bg-amber-50 rounded-xl text-sm font-bold text-amber-800">الأصباغ: {bucketCount} سطلة. تقدير المركبات أدناه للفلين واللاصقة فقط؛ شحن الأصباغ يحدد حسب الوزن.</p>}
      {pieceCount > 0 && <p className="mb-4 p-3 bg-amber-50 rounded-xl text-sm font-bold text-amber-800">فلين بالقطعة: {pieceCount} قطعة. شحن القطع يحدد حسب المقاسات؛ لا تُحوّل إلى كارتونات في هذا التقدير.</p>}
      {/* Prominent Unit Count */}
      <div className="bg-gradient-to-br from-[#0e3c63] to-[#1a4d7a] rounded-xl p-4 mb-2 text-center text-white shadow-md relative overflow-hidden">
          <div className="absolute -top-6 -right-6 w-16 h-16 bg-white opacity-10 rounded-full"></div>
          <p className="text-[10px] text-blue-200 font-bold mb-2 uppercase tracking-widest">{t('agent_dashboard.total_calc_vol')}</p>
          
          <div className="flex justify-around items-end gap-2">
              <div className="flex flex-col items-center">
                  <span className="text-2xl font-black font-mono tracking-tighter">{cartonCount > 0 ? cartonCount.toFixed(1) : '0'}</span>
                  <span className="text-[10px] font-bold text-blue-200">{t('agent_dashboard.carton')}</span>
              </div>
              {bagCount > 0 && (
                  <>
                    <div className="text-xl font-bold text-blue-300 pb-2">+</div>
                    <div className="flex flex-col items-center">
                        <span className="text-2xl font-black font-mono tracking-tighter">{bagCount}</span>
                        <span className="text-[10px] font-bold text-blue-200">{t('agent_dashboard.bag')}</span>
                    </div>
                  </>
              )}
          </div>
      </div>

      {/* Conversion Note */}
      <div className="text-center mb-4">
          <p className="text-[10px] text-gray-500 bg-gray-50 inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-gray-100">
              <Info size={12} className="text-[#0e3c63]"/>
              <span>{t('agent_dashboard.every')} <strong>{t('agent_dashboard.bags_80')}</strong> {t('agent_dashboard.takes_space')} <strong>{t('agent_dashboard.cartons_5')}</strong></span>
          </p>
      </div>

      <div className="grid grid-cols-3 gap-2 mb-4">
        {vehicleOptions.map(vehicle => (
          <button
            key={vehicle.id}
            onClick={() => {
              setLocalSelectedType(vehicle.id);
              if (onTargetVehicleChange) {
                 onTargetVehicleChange(vehicle.id.toUpperCase());
              }
            }}
            className={`py-3 rounded-xl transition-all border flex flex-col items-center justify-center gap-1 ${selectedType === vehicle.id ? 'bg-blue-50 text-[#0e3c63] border-[#0e3c63] shadow-md ring-2 ring-blue-100/50' : 'bg-white text-gray-500 border-gray-200 hover:border-blue-200 hover:bg-gray-50'}`}
          >
            <span className="text-xs font-black">{t(vehicle.label)}</span>
            <span className={`text-[11px] font-mono font-black ${selectedType === vehicle.id ? 'text-[#0e3c63]' : 'text-gray-400'}`}>{vehicle.capacity}</span>
          </button>
        ))}
      </div>

      <div className="bg-gray-50 p-4 rounded-xl border border-gray-200 text-center shadow-inner">
        <p className="text-gray-400 text-[10px] mb-1 font-black uppercase tracking-widest">{t('agent_dashboard.req_vehicles')}</p>
        <div className="flex items-center justify-center gap-2 mb-3">
            <span className="text-3xl font-black text-[#0e3c63] font-mono tracking-tighter">{count}</span>
            <span className="text-sm font-black text-gray-600">{t(label)}</span>
        </div>
        
        {/* Fill across all required vehicles */}
        <div className="w-full bg-gray-200 h-2 rounded-full overflow-hidden shadow-inner border border-gray-100">
           <div 
             className={`h-full transition-all duration-700 ${percentage >= 90 ? 'bg-red-500' : percentage >= 70 ? 'bg-orange-500' : 'bg-green-500'}`} 
             style={{ width: `${percentage}%` }}
           ></div>
        </div>
        <div className="flex justify-between items-center mt-2 px-1">
            <span className={`text-[11px] font-black ${percentage >= 90 ? 'text-red-600' : 'text-gray-600'}`}>{t('agent_dashboard.fill')}: {percentage.toFixed(0)}%</span>
            <span className="text-[10px] text-gray-400 font-mono font-bold">{t('agent_dashboard.capacity_label')}: {capacity}</span>
        </div>
      </div>
    </Card>
  );
};
