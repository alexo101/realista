import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { MapPin, Check, AlertCircle, Loader2 } from "lucide-react";
import { fetchBrowserMapsKey, loadGoogleMaps } from "@/utils/googleMaps";
import { useLanguage } from "@/contexts/language-context";

interface AddressValidatorProps {
  onAddressValidated: (data: {
    formattedAddress: string;
    latitude: number;
    longitude: number;
    locality: string;
    streetName: string;
    streetNumber: string;
  }) => void;
  onAddressInvalidated?: () => void;
  initialLocality?: string;
  initialStreetName?: string;
  initialStreetNumber?: string;
  initialFormattedAddress?: string;
  initialLatitude?: number | null;
  initialLongitude?: number | null;
}

interface GeocodeCandidate {
  formattedAddress: string;
  latitude: number;
  longitude: number;
  placeId: string;
}

export function AddressValidator({
  onAddressValidated,
  onAddressInvalidated,
  initialLocality = "",
  initialStreetName = "",
  initialStreetNumber = "",
  initialFormattedAddress = "",
  initialLatitude = null,
  initialLongitude = null,
}: AddressValidatorProps) {
  const { t } = useLanguage();
  const [locality, setLocality] = useState(initialLocality);
  const [streetName, setStreetName] = useState(initialStreetName);
  const [streetNumber, setStreetNumber] = useState(initialStreetNumber);
  
  const [isValidating, setIsValidating] = useState(false);
  const [isValidated, setIsValidated] = useState(!!initialFormattedAddress);
  const [validatedAddress, setValidatedAddress] = useState(initialFormattedAddress);
  const [latitude, setLatitude] = useState<number | null>(initialLatitude);
  const [longitude, setLongitude] = useState<number | null>(initialLongitude);
  const { data: browserMapsKey } = useQuery({
    queryKey: ["/api/maps-config", "browser-key"],
    queryFn: fetchBrowserMapsKey,
    enabled: isValidated && latitude !== null && longitude !== null,
    retry: false,
  });
  
  const [error, setError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<GeocodeCandidate[]>([]);
  const [showCandidates, setShowCandidates] = useState(false);

  const handleValidate = async () => {
    // Reset states
    setError(null);
    setCandidates([]);
    setShowCandidates(false);
    setIsValidated(false);

    // Basic validation
    if (!locality.trim() || !streetName.trim()) {
      setError(t("propertyForm.address.error.required_fields"));
      return;
    }

    setIsValidating(true);

    try {
      await loadGoogleMaps();

      // Build the address query
      const addressQuery = [
        streetNumber.trim(),
        streetName.trim(),
        locality.trim(),
        "España"
      ].filter(Boolean).join(", ");

      console.log("Validating address:", addressQuery);

      // Use Geocoding API
      const geocoder = new window.google.maps.Geocoder();
      
      geocoder.geocode(
        {
          address: addressQuery,
          componentRestrictions: { country: 'ES' }, // Spain only
        },
        (results: any, status: any) => {
          setIsValidating(false);

          if (status === window.google.maps.GeocoderStatus.OK && results && results.length > 0) {
            console.log("Geocoding results:", results);

            if (results.length === 1) {
              // Single result - auto-select
              const result: any = results[0];
              handleSelectCandidate({
                formattedAddress: result.formatted_address,
                latitude: result.geometry.location.lat(),
                longitude: result.geometry.location.lng(),
                placeId: result.place_id,
              });
            } else {
              // Multiple results - show candidates
              const candidateList = results.slice(0, 5).map((result: any) => ({
                formattedAddress: result.formatted_address,
                latitude: result.geometry.location.lat(),
                longitude: result.geometry.location.lng(),
                placeId: result.place_id,
              }));
              setCandidates(candidateList);
              setShowCandidates(true);
            }
          } else if (status === window.google.maps.GeocoderStatus.ZERO_RESULTS) {
            setError(t("propertyForm.address.error.not_found"));
          } else {
            setError(t("propertyForm.address.error.validation"));
            console.error("Geocoding error:", status);
          }
        }
      );
    } catch (error) {
      console.error("Error during geocoding:", error);
      setError(t("propertyForm.address.error.connection"));
      setIsValidating(false);
    }
  };

  const handleSelectCandidate = (candidate: GeocodeCandidate) => {
    setValidatedAddress(candidate.formattedAddress);
    setLatitude(candidate.latitude);
    setLongitude(candidate.longitude);
    setIsValidated(true);
    setShowCandidates(false);
    setCandidates([]);

    // Notify parent
    onAddressValidated({
      formattedAddress: candidate.formattedAddress,
      latitude: candidate.latitude,
      longitude: candidate.longitude,
      locality,
      streetName,
      streetNumber,
    });
  };

  const handleRelocalize = () => {
    setIsValidated(false);
    setValidatedAddress("");
    setLatitude(null);
    setLongitude(null);
    setError(null);
    setCandidates([]);
    setShowCandidates(false);
    
    // Notify parent that address is now invalid
    if (onAddressInvalidated) {
      onAddressInvalidated();
    }
  };

  return (
    <div className="space-y-4">
      {/* Input Fields */}
      <div className="space-y-3">
        <div>
          <Label htmlFor="locality">{t("propertyForm.address.locality")}</Label>
          <Input
            id="locality"
            placeholder={t("propertyForm.address.locality_placeholder")}
            value={locality}
            onChange={(e) => setLocality(e.target.value)}
            disabled={isValidated}
            data-testid="input-locality"
          />
        </div>

        <div>
          <Label htmlFor="streetName">{t("propertyForm.address.street_name")}</Label>
          <Input
            id="streetName"
            placeholder={t("propertyForm.address.street_name_placeholder")}
            value={streetName}
            onChange={(e) => setStreetName(e.target.value)}
            disabled={isValidated}
            data-testid="input-street-name"
          />
        </div>

        <div>
          <Label htmlFor="streetNumber">{t("propertyForm.address.number")}</Label>
          <Input
            id="streetNumber"
            placeholder={t("propertyForm.address.number_placeholder")}
            value={streetNumber}
            onChange={(e) => setStreetNumber(e.target.value)}
            disabled={isValidated}
            data-testid="input-street-number"
          />
        </div>
      </div>

      {/* Validate Button */}
      {!isValidated && (
        <Button
          onClick={handleValidate}
          disabled={isValidating}
          className="w-full"
          data-testid="button-validate-address"
        >
          {isValidating ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {t("propertyForm.address.validating")}
            </>
          ) : (
            <>
              <MapPin className="mr-2 h-4 w-4" />
              {t("propertyForm.address.validate")}
            </>
          )}
        </Button>
      )}

      {/* Error Message */}
      {error && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* Multiple Candidates Selection */}
      {showCandidates && candidates.length > 0 && (
        <div className="border rounded-lg p-4 space-y-2">
          <p className="font-medium text-sm">{t("propertyForm.address.multiple_results")}</p>
          <div className="space-y-2">
            {candidates.map((candidate, index) => (
              <button
                key={candidate.placeId}
                onClick={() => handleSelectCandidate(candidate)}
                className="w-full text-left p-3 border rounded-md hover:bg-accent hover:border-primary transition-colors"
                data-testid={`button-candidate-${index}`}
              >
                <div className="flex items-start gap-2">
                  <MapPin className="h-4 w-4 mt-1 text-muted-foreground flex-shrink-0" />
                  <span className="text-sm">{candidate.formattedAddress}</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Success Panel with Map (full validation) */}
      {isValidated && validatedAddress && latitude !== null && longitude !== null && (
        <div className="border border-green-500 bg-green-50 rounded-lg p-4 space-y-3">
          <div className="flex items-start gap-2">
            <Check className="h-5 w-5 text-green-600 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-medium text-green-900 text-sm">{t("propertyForm.address.found")}</p>
              <p className="text-sm text-green-800 mt-1">{validatedAddress}</p>
            </div>
          </div>

          {/* Embedded Map */}
          {browserMapsKey && <div className="rounded-md overflow-hidden border border-green-300">
            <iframe
              width="100%"
              height="200"
              style={{ border: 0 }}
              loading="lazy"
              src={`https://www.google.com/maps/embed/v1/place?key=${encodeURIComponent(browserMapsKey)}&q=${latitude},${longitude}&zoom=16`}
              data-testid="map-validated-address"
            />
          </div>}

          {/* Re-localize Button */}
          <Button
            onClick={handleRelocalize}
            variant="outline"
            size="sm"
            className="w-full"
            data-testid="button-relocalize"
          >
            {t("propertyForm.address.change")}
          </Button>
        </div>
      )}

      {/* Warning Panel (address exists but needs coordinates) */}
      {isValidated && validatedAddress && (latitude === null || longitude === null) && (
        <div className="border border-yellow-500 bg-yellow-50 rounded-lg p-4 space-y-3">
          <div className="flex items-start gap-2">
            <AlertCircle className="h-5 w-5 text-yellow-600 flex-shrink-0 mt-0.5" />
            <div className="flex-1">
              <p className="font-medium text-yellow-900 text-sm">{t("propertyForm.address.saved_without_coordinates")}</p>
              <p className="text-sm text-yellow-800 mt-1">{validatedAddress}</p>
              <p className="text-xs text-yellow-700 mt-2">
                {t("propertyForm.address.revalidate_help")}
              </p>
            </div>
          </div>

          {/* Re-validate Button */}
          <Button
            onClick={handleRelocalize}
            variant="outline"
            size="sm"
            className="w-full border-yellow-600 text-yellow-900 hover:bg-yellow-100"
            data-testid="button-revalidate"
          >
            {t("propertyForm.address.revalidate")}
          </Button>
        </div>
      )}
    </div>
  );
}
