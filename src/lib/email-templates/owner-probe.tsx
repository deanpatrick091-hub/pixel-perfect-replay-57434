import { Body, Container, Head, Heading, Html, Text } from "@react-email/components";
import type { TemplateEntry } from "./registry";

function OwnerProbe() {
  return <Html lang="en-GB"><Head /><Body><Container>
    <Heading>TEST — Bondfire email delivery</Heading>
    <Text>This is your explicitly requested owner-only email delivery test. No subscription, payment, or charge has been created or changed.</Text>
    <Text>The attached text file is a delivery-test artefact, not a billing document.</Text>
  </Container></Body></Html>;
}
export const ownerProbeTemplate: TemplateEntry = {
  component: OwnerProbe,
  subject: "TEST — Bondfire email delivery (no charge)",
  displayName: "Temporary Bondfire owner delivery probe",
};
