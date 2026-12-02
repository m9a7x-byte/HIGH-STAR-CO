import type { VehicleConfig } from '../types';

export const getShippingLoad = (cartons: number, bags: number) => cartons + bags * (5 / 80);

export const getVehicleOptions = (config: Pick<VehicleConfig, 'kiaCapacity' | 'canterCapacity' | 'trailerCapacity'>) => [
    { id: 'kia', label: 'agent_dashboard.vehicle_kia', capacity: Number(config.kiaCapacity) },
    { id: 'canter', label: 'agent_dashboard.vehicle_canter', capacity: Number(config.canterCapacity) },
    { id: 'trailer', label: 'agent_dashboard.vehicle_trailer', capacity: Number(config.trailerCapacity) }
] as const;

export const isShippingLoadOverCapacity = (load: number, capacity: number) => {
    const tolerance = Number.EPSILON * 4 * Math.max(Math.abs(load), Math.abs(capacity));
    return load - capacity > tolerance;
};

export const getRequiredVehicles = (load: number, capacity: number) => {
    if (!Number.isFinite(load) || load < 0 || !Number.isFinite(capacity) || capacity <= 0) return null;
    const fullVehicles = Math.floor(load / capacity);
    if (!Number.isFinite(fullVehicles)) return null;
    return fullVehicles + Number(isShippingLoadOverCapacity(load, fullVehicles * capacity));
};

export const getVehicleFillPercentage = (load: number, capacity: number, count: number) =>
    count > 0 ? Math.min((load / capacity / count) * 100, 100) : 0;
