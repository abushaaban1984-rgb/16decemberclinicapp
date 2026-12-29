// The clinic's specialties and doctors, used by booking and the admin dashboard.

const SPECIALTIES = [
  {
    id: "general-physician",
    name: "General Physician",
    icon: "bi-plus-square",
    description: "Everyday health support, check-ups, and care for common concerns.",
    doctors: [{ id: "sara-ahmed", name: "Dr. Sara Ahmed" }],
  },
  {
    id: "ent",
    name: "ENT",
    icon: "bi-ear",
    description: "Care for ear, nose, and throat concerns.",
    doctors: [{ id: "omar-khan", name: "Dr. Omar Khan" }],
  },
  {
    id: "dentist",
    name: "Dentist",
    icon: "bi-emoji-smile",
    description: "Gentle dental care to keep your smile healthy.",
    doctors: [{ id: "lina-haddad", name: "Dr. Lina Haddad" }],
  },
  {
    id: "cardiologist",
    name: "Cardiologist",
    icon: "bi-heart-pulse",
    description: "Expert heart health assessments and ongoing support.",
    doctors: [{ id: "raj-mehta", name: "Dr. Raj Mehta" }],
  },
];

// Every doctor, in the order above, with their specialty.
const DOCTORS = SPECIALTIES.flatMap((specialty) =>
  specialty.doctors.map((doctor) => ({ ...doctor, specialty: specialty.name })),
);

module.exports = { SPECIALTIES, DOCTORS };
