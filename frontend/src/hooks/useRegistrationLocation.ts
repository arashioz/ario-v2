import { useCallback, useRef, useState } from 'react';
import { getCurrentPosition, geoErrorMessage, lastKnownPosition, TEHRAN } from '../lib/map';
import { LOCATION_MESSAGES } from '../services/location/locationTypes';
import { isSecureContext, queryPermission } from '../services/permissions';

export type RegistrationLocation = {
  latitude: number | undefined;
  longitude: number | undefined;
  previewLat: number;
  previewLng: number;
  locating: boolean;
  geoError: string | null;
  geoHint: string;
  pinFromAddress: boolean;
  hasCoords: boolean;
  requestLocation: () => Promise<void>;
  setFromMap: (lat: number, lng: number) => void;
  setFromAddress: (lat: number, lng: number) => void;
  reset: () => void;
  prepareOnOpen: () => void;
  setGeoHintMessage: (msg: string) => void;
};

/**
 * Location state for new-customer forms: map preview always has a center; saved coords
 * are only set after GPS, geocode, or map picker (not the default Tehran placeholder).
 */
export function useRegistrationLocation(): RegistrationLocation {
  const [latitude, setLatitude] = useState<number | undefined>();
  const [longitude, setLongitude] = useState<number | undefined>();
  const [previewLat, setPreviewLat] = useState(TEHRAN[0]);
  const [previewLng, setPreviewLng] = useState(TEHRAN[1]);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [geoHint, setGeoHint] = useState('');
  const [pinFromAddress, setPinFromAddress] = useState(false);
  const [hasCoords, setHasCoords] = useState(false);
  const skipGeo = useRef(false);

  const reset = useCallback(() => {
    setLatitude(undefined);
    setLongitude(undefined);
    setPreviewLat(TEHRAN[0]);
    setPreviewLng(TEHRAN[1]);
    setLocating(false);
    setGeoError(null);
    setGeoHint('');
    setPinFromAddress(false);
    setHasCoords(false);
    skipGeo.current = false;
  }, []);

  const applyPoint = useCallback((lat: number, lng: number, fromAddress: boolean) => {
    setLatitude(lat);
    setLongitude(lng);
    setPreviewLat(lat);
    setPreviewLng(lng);
    setHasCoords(true);
    setPinFromAddress(fromAddress);
    setGeoError(null);
  }, []);

  const requestLocation = useCallback(async () => {
    setGeoError(null);
    if (!isSecureContext()) {
      setGeoError(LOCATION_MESSAGES['insecure-context']);
      return;
    }
    setLocating(true);
    try {
      const { lat, lng } = await getCurrentPosition();
      applyPoint(lat, lng, false);
      setGeoHint('');
      skipGeo.current = true;
    } catch (err) {
      setGeoError(geoErrorMessage(err));
    } finally {
      setLocating(false);
    }
  }, [applyPoint]);

  const prepareOnOpen = useCallback(() => {
    const last = lastKnownPosition();
    if (last) {
      setPreviewLat(last.lat);
      setPreviewLng(last.lng);
      setGeoHint('آخرین موقعیت شناخته‌شده روی نقشه است. برای دقت، اجازهٔ GPS را بدهید.');
    } else {
      setPreviewLat(TEHRAN[0]);
      setPreviewLng(TEHRAN[1]);
      setGeoHint('برای ثبت موقعیت مشتری، اجازهٔ GPS را بدهید یا پین را روی نقشه بگذارید.');
    }
    if (!isSecureContext()) {
      setGeoError(LOCATION_MESSAGES['insecure-context']);
      return;
    }
    setGeoError(null);
    void (async () => {
      const state = await queryPermission('geolocation');
      if (state === 'denied') {
        setGeoHint('دسترسی موقعیت بسته است. از تنظیمات مرورگر Allow کنید یا پین را دستی بگذارید.');
        return;
      }
      if (state === 'granted' || state === 'prompt') {
        await requestLocation();
      }
    })();
  }, [requestLocation]);

  const setGeoHintMessage = useCallback((msg: string) => setGeoHint(msg), []);

  return {
    latitude,
    longitude,
    previewLat,
    previewLng,
    locating,
    geoError,
    geoHint,
    pinFromAddress,
    hasCoords,
    requestLocation,
    setFromMap: (lat, lng) => {
      skipGeo.current = true;
      applyPoint(lat, lng, false);
    },
    setFromAddress: (lat, lng) => {
      if (skipGeo.current) {
        skipGeo.current = false;
        return;
      }
      applyPoint(lat, lng, true);
      setGeoHint('موقعیت از روی آدرس روی نقشه گذاشته شد.');
    },
    reset,
    prepareOnOpen,
    setGeoHintMessage,
  };
}