import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useJsApiLoader, GoogleMap, MarkerF, DirectionsRenderer, Autocomplete } from '@react-google-maps/api';
import { extractCoordinates } from '../../utils/location';
import { lookupIndianPincode, validateIndianPincode } from '../../utils/pincode';

const LIBRARIES = ['places'];

function extractGoogleAddressParts(components = []) {
  const get = (...types) => components.find((c) => types.some((t) => c.types?.includes(t)))?.long_name || '';
  return {
    city: get('locality', 'administrative_area_level_2', 'sublocality_level_1'),
    state: get('administrative_area_level_1'),
    pincode: get('postal_code')
  };
}

export default function GoogleMapView({
  apiKey,
  value,
  onChange,
  markers = [],
  route = false,
  onRouteInfo,
  height = 300,
  selectable = false,
  valueKind = 'customer'
}) {
  const { isLoaded, loadError } = useJsApiLoader({
    googleMapsApiKey: apiKey,
    libraries: LIBRARIES
  });

  const [map, setMap] = useState(null);
  const [directions, setDirections] = useState(null);
  const [pincodeQuery, setPincodeQuery] = useState(value?.pincode || '');
  const [lookingUpPincode, setLookingUpPincode] = useState(false);
  const [searchError, setSearchError] = useState('');
  const autocompleteRef = useRef(null);

  useEffect(() => {
    if (value?.pincode) setPincodeQuery(value.pincode);
  }, [value?.pincode]);

  const coords = extractCoordinates(value);
  const defaultCenter = coords || { lat: 22.9734, lng: 78.6569 }; // Center of India until user selects location

  const onLoad = useCallback((mapInstance) => {
    setMap(mapInstance);
  }, []);

  const onUnmount = useCallback(() => {
    setMap(null);
  }, []);

  // Handle map click for selectable mode
  const handleMapClick = (event) => {
    if (!selectable || !event.latLng) return;
    const lat = event.latLng.lat();
    const lng = event.latLng.lng();
    setSearchError('');

    // Geocode clicked location
    if (window.google?.maps?.Geocoder) {
      const geocoder = new window.google.maps.Geocoder();
      geocoder.geocode({ location: { lat, lng } }, (results, status) => {
        if (status === 'OK' && results?.[0]) {
          const parts = extractGoogleAddressParts(results[0].address_components);
          if (parts.pincode) setPincodeQuery(parts.pincode);
          onChange?.({
            lat,
            lng,
            address: results[0].formatted_address,
            ...parts
          });
        } else {
          onChange?.({
            lat,
            lng,
            address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`
          });
        }
      });
    } else {
      onChange?.({ lat, lng, address: `${lat.toFixed(5)}, ${lng.toFixed(5)}` });
    }
  };

  const onPlaceChanged = () => {
    if (autocompleteRef.current !== null) {
      const place = autocompleteRef.current.getPlace();
      if (place.geometry?.location) {
        const lat = place.geometry.location.lat();
        const lng = place.geometry.location.lng();
        const parts = extractGoogleAddressParts(place.address_components);
        if (parts.pincode) setPincodeQuery(parts.pincode);
        setSearchError('');
        onChange?.({
          lat,
          lng,
          address: place.formatted_address || place.name || '',
          ...parts
        });
        if (map) {
          map.panTo({ lat, lng });
          map.setZoom(15);
        }
      }
    }
  };

  const lookupPincode = async (event) => {
    event?.preventDefault?.();
    const validation = validateIndianPincode(pincodeQuery);
    if (!validation.valid) {
      setSearchError(validation.error);
      return;
    }
    setLookingUpPincode(true);
    setSearchError('');
    try {
      let resolved = null;
      if (window.google?.maps?.Geocoder) {
        resolved = await new Promise((resolve) => {
          const geocoder = new window.google.maps.Geocoder();
          const timer = setTimeout(() => resolve(null), 6000);
          geocoder.geocode(
            { address: validation.pincode, componentRestrictions: { country: 'IN', postalCode: validation.pincode } },
            (results, status) => {
              clearTimeout(timer);
              if (status === 'OK' && results?.[0]?.geometry?.location) {
                const loc = results[0].geometry.location;
                const parts = extractGoogleAddressParts(results[0].address_components);
                resolve({
                  lat: loc.lat(),
                  lng: loc.lng(),
                  address: results[0].formatted_address || validation.pincode,
                  city: parts.city,
                  state: parts.state,
                  pincode: parts.pincode || validation.pincode
                });
              } else {
                resolve(null);
              }
            }
          );
        });
      }
      if (!resolved) {
        resolved = await lookupIndianPincode(validation.pincode);
      }
      setPincodeQuery(resolved.pincode || validation.pincode);
      onChange?.(resolved);
      if (map) {
        map.panTo({ lat: resolved.lat, lng: resolved.lng });
        map.setZoom(14);
      }
    } catch (error) {
      setSearchError(error?.message || 'PIN code lookup failed. Try pinning your location on the map.');
    } finally {
      setLookingUpPincode(false);
    }
  };

  // Calculate Google Maps Directions when route is enabled
  useEffect(() => {
    if (!route || !isLoaded || !coords || markers.length === 0) {
      setDirections(null);
      return;
    }

    const firstWorker = markers[0];
    const workerCoords = extractCoordinates(firstWorker);
    if (!workerCoords) return;

    const directionsService = new window.google.maps.DirectionsService();
    directionsService.route(
      {
        origin: new window.google.maps.LatLng(workerCoords.lat, workerCoords.lng),
        destination: new window.google.maps.LatLng(coords.lat, coords.lng),
        travelMode: window.google.maps.TravelMode.DRIVING
      },
      (result, status) => {
        if (status === window.google.maps.DirectionsStatus.OK) {
          setDirections(result);
          const routeLeg = result.routes[0]?.legs[0];
          if (routeLeg && onRouteInfo) {
            onRouteInfo({
              distanceKm: (routeLeg.distance?.value || 0) / 1000,
              durationMinutes: (routeLeg.duration?.value || 0) / 60,
              approximate: false
            });
          }
        }
      }
    );
  }, [route, isLoaded, coords?.lat, coords?.lng, markers]);

  if (loadError) {
    return (
      <div className="flex h-64 items-center justify-center bg-slate-50 text-xs text-rose-600 p-4 rounded-xl border border-rose-200">
        Google Maps failed to load: {loadError.message}
      </div>
    );
  }

  if (!isLoaded) {
    return (
      <div style={{ height }} className="flex items-center justify-center bg-slate-50 text-xs text-slate-500 animate-pulse rounded-xl border border-slate-200">
        Loading Google Maps…
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      {selectable && (
        <div className="space-y-2 border-b border-slate-100 p-3">
          <Autocomplete
            onLoad={(auto) => { autocompleteRef.current = auto; }}
            onPlaceChanged={onPlaceChanged}
            options={{ componentRestrictions: { country: 'in' } }}
          >
            <input
              type="text"
              placeholder="Search Indian landmark, area, or PIN code with Google Maps"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-forest-600 focus:outline-none"
            />
          </Autocomplete>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="google-map-pincode" className="text-xs font-semibold text-slate-600">
              PIN code
            </label>
            <input
              id="google-map-pincode"
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={pincodeQuery}
              onChange={(event) => setPincodeQuery(event.target.value.replace(/\s+/g, ''))}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  lookupPincode();
                }
              }}
              placeholder="e.g. 560038"
              className="w-36 rounded-lg border border-slate-200 px-3 py-1.5 text-sm focus:border-forest-600 focus:outline-none"
            />
            <button
              type="button"
              onClick={lookupPincode}
              disabled={lookingUpPincode}
              className="rounded-lg border border-forest-200 bg-forest-50 px-3 py-1.5 text-xs font-bold text-forest-700 transition hover:bg-forest-100 disabled:opacity-60"
            >
              {lookingUpPincode ? 'Looking up…' : 'Lookup PIN'}
            </button>
          </div>
          {searchError && (
            <p role="status" className="text-xs text-rose-700">
              {searchError}
            </p>
          )}
          {value?.address && (
            <p className="text-xs font-medium text-forest-700">
              Selected: {value.address}
            </p>
          )}
        </div>
      )}

      <div style={{ height, width: '100%' }}>
        <GoogleMap
          mapContainerStyle={{ width: '100%', height: '100%' }}
          center={defaultCenter}
          zoom={coords ? 14 : 11}
          onLoad={onLoad}
          onUnmount={onUnmount}
          onClick={handleMapClick}
          options={{
            disableDefaultUI: false,
            zoomControl: true,
            streetViewControl: false,
            mapTypeControl: false
          }}
        >
          {coords && (
            <MarkerF
              position={{ lat: coords.lat, lng: coords.lng }}
              title={valueKind === 'destination' ? 'Job Destination' : 'Job Location'}
            />
          )}

          {markers.map((m, idx) => {
            const mCoords = extractCoordinates(m);
            if (!mCoords) return null;
            return (
              <MarkerF
                key={m.id || idx}
                position={{ lat: mCoords.lat, lng: mCoords.lng }}
                title={m.name || 'Worker'}
                icon={{
                  url: 'https://maps.google.com/mapfiles/ms/icons/green-dot.png'
                }}
              />
            );
          })}

          {directions && <DirectionsRenderer directions={directions} />}
        </GoogleMap>
      </div>
    </div>
  );
}
